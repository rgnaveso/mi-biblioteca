#!/usr/bin/env python3
r"""Genera indice.json.gz y descripciones/XXXX.json.gz a partir de metadata.db de Calibre.

Uso:
    python generar_indice.py "C:\Ruta\A\OneDrive\Biblioteca" "C:\Ruta\A\OneDrive\CalibreMovil"
"""
import argparse
import gzip
import json
import os
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

TROZO = 500
CAMPOS = [
    "id", "titulo", "autores", "autor_orden", "serie", "serie_indice",
    "etiquetas", "anio", "paginas", "leido", "ruta", "fichero", "formatos"
]


def detectar_columna_personalizada(cur, nombres_posibles):
    """Busca en custom_columns una columna cuyo label o name coincida con nombres_posibles."""
    cur.execute("SELECT id, label, datatype FROM custom_columns")
    for cid, label, dtype in cur.fetchall():
        if label.lower() in nombres_posibles:
            return f"custom_column_{cid}", dtype
    return None, None


def obtener_mapa_custom(cur, tabla, dtype):
    if not tabla:
        return {}
    try:
        if dtype in ("bool", "int", "float", "text", "datetime"):
            cur.execute(f"SELECT book, value FROM {tabla}")
            return dict(cur.fetchall())
    except sqlite3.Error:
        pass
    return {}


def escribir_gz(destino: Path, datos):
    """Escribe JSON comprimido en un fichero temporal y lo cambia por el definitivo
    de golpe, para que OneDrive nunca suba un fichero a medio escribir."""
    temporal = destino.with_name(destino.name + ".tmp")
    with gzip.open(temporal, "wt", encoding="utf-8", compresslevel=9) as f:
        json.dump(datos, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(temporal, destino)


def exportar(ruta_biblioteca: Path, ruta_salida: Path):
    db_path = ruta_biblioteca / "metadata.db"
    if not db_path.exists():
        raise FileNotFoundError(f"No se encontró metadata.db en {ruta_biblioteca}")

    # as_uri() codifica espacios, tildes, # o ? de la ruta, que romperían "file:{ruta}".
    con = sqlite3.connect(db_path.as_uri() + "?mode=ro", uri=True)
    cur = con.cursor()

    # Columnas personalizadas habituales en Calibre para páginas y leído
    tabla_pags, tipo_pags = detectar_columna_personalizada(cur, {"pages", "paginas", "páginas", "pags"})
    tabla_leido, tipo_leido = detectar_columna_personalizada(cur, {"read", "leido", "leído"})
    mapa_pags = obtener_mapa_custom(cur, tabla_pags, tipo_pags)
    mapa_leido = obtener_mapa_custom(cur, tabla_leido, tipo_leido)

    # Autores por libro
    cur.execute("""
        SELECT bal.book, a.name
        FROM books_authors_link bal
        JOIN authors a ON a.id = bal.author
        ORDER BY bal.id
    """)
    autores_libro = {}
    for bid, nombre in cur.fetchall():
        # Calibre guarda las comas del nombre como "|" ("Martin| Jr" es "Martin, Jr").
        autores_libro.setdefault(bid, []).append(nombre.replace("|", ","))

    # Serie por libro
    cur.execute("""
        SELECT bsl.book, s.name
        FROM books_series_link bsl
        JOIN series s ON s.id = bsl.series
    """)
    serie_libro = dict(cur.fetchall())

    # Etiquetas por libro
    cur.execute("""
        SELECT btl.book, t.name
        FROM books_tags_link btl
        JOIN tags t ON t.id = btl.tag
        ORDER BY t.name
    """)
    etiquetas_libro = {}
    for bid, tag in cur.fetchall():
        etiquetas_libro.setdefault(bid, []).append(tag)

    # Ficheros por libro: todos los formatos, con el EPUB primero.
    # "fichero" (solo EPUB) se mantiene para las versiones antiguas de la app.
    cur.execute("SELECT book, UPPER(format), name FROM data ORDER BY book, UPPER(format)")
    formatos_libro = {}
    for bid, fmt, nombre in cur.fetchall():
        formatos_libro.setdefault(bid, []).append([fmt, f"{nombre}.{fmt.lower()}"])
    for lista in formatos_libro.values():
        lista.sort(key=lambda f: (f[0] != "EPUB", f[0]))
    epub_libro = {bid: f[0][1] for bid, f in formatos_libro.items() if f[0][0] == "EPUB"}

    # Descripciones (sinopsis)
    cur.execute("SELECT book, text FROM comments")
    comentarios = {bid: txt for bid, txt in cur.fetchall() if txt and txt.strip()}

    # Libros
    cur.execute("SELECT id, title, author_sort, series_index, pubdate, path FROM books ORDER BY id")
    libros = []
    trozos_desc = {}

    for bid, titulo, autor_orden, serie_idx, pubdate, path in cur.fetchall():
        autores = " & ".join(autores_libro.get(bid, []))
        serie = serie_libro.get(bid, "")
        s_idx = serie_idx if serie else None
        if s_idx is not None and float(s_idx).is_integer():
            s_idx = int(s_idx)

        etiquetas = ", ".join(etiquetas_libro.get(bid, []))
        anio = None
        if pubdate and str(pubdate)[:4].isdigit():
            a = int(str(pubdate)[:4])
            if a > 101:  # 0101 es la fecha vacía por defecto en Calibre
                anio = a

        paginas = mapa_pags.get(bid)
        paginas = int(paginas) if isinstance(paginas, (int, float)) and paginas > 0 else None
        leido = 1 if mapa_leido.get(bid) else 0
        fichero = epub_libro.get(bid, "")

        libros.append([
            bid, titulo or "", autores, autor_orden or autores,
            serie, s_idx, etiquetas, anio, paginas, leido,
            (path or "").replace("\\", "/"), fichero, formatos_libro.get(bid, [])
        ])

        if bid in comentarios:
            num_trozo = bid // TROZO
            trozos_desc.setdefault(num_trozo, {})[str(bid)] = comentarios[bid]

    con.close()

    # Guardar índice principal
    ruta_salida.mkdir(parents=True, exist_ok=True)
    indice = {
        "generado": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "trozo": TROZO,
        "campos": CAMPOS,
        "libros": libros,
    }
    archivo_indice = ruta_salida / "indice.json.gz"
    escribir_gz(archivo_indice, indice)

    # Guardar bloques de descripciones
    dir_desc = ruta_salida / "descripciones"
    dir_desc.mkdir(parents=True, exist_ok=True)
    vigentes = set()
    for num_trozo, d in trozos_desc.items():
        archivo_trozo = dir_desc / f"{num_trozo:04d}.json.gz"
        escribir_gz(archivo_trozo, d)
        vigentes.add(archivo_trozo.name)
    # Borra los bloques que ya no tienen ninguna sinopsis (libros eliminados de Calibre).
    for viejo in dir_desc.glob("*.json.gz"):
        if viejo.name not in vigentes:
            viejo.unlink()

    print(f"Índice generado: {len(libros)} libros en {archivo_indice}")
    print(f"Descripciones: {len(trozos_desc)} bloques en {dir_desc}")


def main():
    ap = argparse.ArgumentParser(description="Genera el índice comprimido de Calibre para Mi Biblioteca.")
    ap.add_argument("biblioteca", nargs="?", default="../Biblioteca", help="Carpeta de la biblioteca de Calibre (donde está metadata.db)")
    ap.add_argument("salida", nargs="?", default="../CalibreMovil", help="Carpeta de salida en OneDrive para indice.json.gz y descripciones/")
    args = ap.parse_args()
    exportar(Path(args.biblioteca).resolve(), Path(args.salida).resolve())


if __name__ == "__main__":
    main()
