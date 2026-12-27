#!/usr/bin/env python3
"""Crea una biblioteca de Calibre de prueba (metadata.db y ficheros) para las pruebas.

Uso: python tests/biblioteca_prueba.py CARPETA
"""
import sqlite3
import sys
from pathlib import Path

ESQUEMA = """
CREATE TABLE books(id INTEGER PRIMARY KEY, title TEXT, sort TEXT, timestamp TEXT, pubdate TEXT,
                   series_index REAL, author_sort TEXT, path TEXT, has_cover INT);
CREATE TABLE authors(id INTEGER PRIMARY KEY, name TEXT, sort TEXT);
CREATE TABLE books_authors_link(id INTEGER PRIMARY KEY, book INT, author INT);
CREATE TABLE series(id INTEGER PRIMARY KEY, name TEXT);
CREATE TABLE books_series_link(id INTEGER PRIMARY KEY, book INT, series INT);
CREATE TABLE tags(id INTEGER PRIMARY KEY, name TEXT);
CREATE TABLE books_tags_link(id INTEGER PRIMARY KEY, book INT, tag INT);
CREATE TABLE data(id INTEGER PRIMARY KEY, book INT, format TEXT, uncompressed_size INT, name TEXT);
CREATE TABLE comments(id INTEGER PRIMARY KEY, book INT, text TEXT);
CREATE TABLE custom_columns(id INTEGER PRIMARY KEY, label TEXT, name TEXT, datatype TEXT);
CREATE TABLE custom_column_1(id INTEGER PRIMARY KEY, book INT, value BOOL);
CREATE TABLE custom_column_2(id INTEGER PRIMARY KEY, book INT, value INT);
"""

# id, autor (nombre, orden), título, serie, nº en la serie, etiquetas, formatos, leído, páginas
AUTORES = {
    1: ("Ursula K. Le Guin", "Le Guin, Ursula K."),
    2: ("Isaac Asimov", "Asimov, Isaac"),
    3: ("Ana María Matute", "Matute, Ana María"),
    4: ("Martin| Jr", "Martin, Jr"),  # Calibre guarda las comas del nombre como "|"
}
SERIES = {1: "Terramar", 2: "Fundación"}
ETIQUETAS = {1: "Fantasía", 2: "Ciencia ficción", 3: "Clásicos"}
LIBROS = [
    (1, 1, "Un mago de Terramar", 1, 1, [1, 3], ["EPUB", "PDF"], True, 200),
    (2, 1, "La costa más lejana", 1, 3, [1], ["EPUB"], False, None),
    (3, 2, "Fundación", 2, 1, [2, 3], ["MOBI", "AZW3"], False, 250),
    (4, 2, "Fundación e Imperio", 2, 2, [2], ["PDF"], False, None),
    (5, 3, "Primera memoria", None, None, [3], ["EPUB"], False, None),
    (6, 3, "Sin ficheros", None, None, [], [], False, None),
    (1203, 4, "Libro: del «otro» trozo?", None, None, [], ["epub"], False, None),
]


def crear(carpeta):
    carpeta = Path(carpeta)
    carpeta.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(carpeta / "metadata.db")
    c = con.cursor()
    c.executescript(ESQUEMA)
    c.executemany("INSERT INTO authors VALUES(?,?,?)", [(k, n, o) for k, (n, o) in AUTORES.items()])
    c.executemany("INSERT INTO series VALUES(?,?)", SERIES.items())
    c.executemany("INSERT INTO tags VALUES(?,?)", ETIQUETAS.items())
    c.execute("INSERT INTO custom_columns VALUES(1,'read','Leído','bool')")
    c.execute("INSERT INTO custom_columns VALUES(2,'pages','Páginas','int')")
    for bid, aut, titulo, serie, n_serie, etiquetas, formatos, leido, paginas in LIBROS:
        nombre_autor, orden = AUTORES[aut]
        limpio = "".join(ch if ch.isalnum() or ch in " ." else "_" for ch in titulo)
        ruta = f"{nombre_autor.replace('|', ',')}/{limpio} ({bid})"
        (carpeta / ruta).mkdir(parents=True, exist_ok=True)
        c.execute("INSERT INTO books VALUES(?,?,?,?,?,?,?,?,1)",
                  (bid, titulo, titulo, "2024-01-01", f"{1960 + bid % 60}-01-01", n_serie or 1, orden, ruta))
        c.execute("INSERT INTO books_authors_link(book,author) VALUES(?,?)", (bid, aut))
        if serie:
            c.execute("INSERT INTO books_series_link(book,series) VALUES(?,?)", (bid, serie))
        for e in etiquetas:
            c.execute("INSERT INTO books_tags_link(book,tag) VALUES(?,?)", (bid, e))
        base = f"{limpio} - {nombre_autor.replace('|', ',')}"
        for fmt in formatos:
            c.execute("INSERT INTO data(book,format,uncompressed_size,name) VALUES(?,?,?,?)", (bid, fmt, 100, base))
            (carpeta / ruta / f"{base}.{fmt.lower()}").write_bytes(f"{fmt.upper()} de {titulo}".encode())
        if leido:
            c.execute("INSERT INTO custom_column_1(book,value) VALUES(?,1)", (bid,))
        if paginas:
            c.execute("INSERT INTO custom_column_2(book,value) VALUES(?,?)", (bid, paginas))
        c.execute("INSERT INTO comments(book,text) VALUES(?,?)", (bid, f"<p>Sinopsis de <b>{titulo}</b></p>"))
    con.commit()
    con.close()


if __name__ == "__main__":
    crear(sys.argv[1])
