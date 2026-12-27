"""Pruebas de generar_indice.py con una biblioteca de Calibre de prueba.

Ejecutar desde la raíz del proyecto: python -m unittest discover -s tests -v
"""
import gzip
import json
import sys
import tempfile
import unittest
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(RAIZ), str(RAIZ / "tests")]
import biblioteca_prueba  # noqa: E402
import generar_indice  # noqa: E402


def leer_gz(ruta):
    with gzip.open(ruta, "rt", encoding="utf-8") as f:
        return json.load(f)


class GenerarIndice(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        # Espacios, eñe y # en la ruta: rompían la conexión a SQLite en versiones anteriores.
        base = Path(self.tmp.name) / "One Drive #Ñ"
        self.bib, self.salida = base / "Biblioteca", base / "CalibreMovil"
        biblioteca_prueba.crear(self.bib)
        generar_indice.exportar(self.bib, self.salida)
        self.indice = leer_gz(self.salida / "indice.json.gz")
        c = {n: i for i, n in enumerate(self.indice["campos"])}
        self.libros = {f[c["id"]]: {n: f[i] for n, i in c.items()} for f in self.indice["libros"]}

    def tearDown(self):
        self.tmp.cleanup()

    def test_campos_y_libros(self):
        self.assertEqual(self.indice["campos"], generar_indice.CAMPOS)
        self.assertEqual(self.indice["trozo"], 500)
        self.assertEqual(len(self.libros), len(biblioteca_prueba.LIBROS))

    def test_formatos_con_epub_primero(self):
        self.assertEqual([f[0] for f in self.libros[1]["formatos"]], ["EPUB", "PDF"])
        self.assertEqual([f[0] for f in self.libros[3]["formatos"]], ["AZW3", "MOBI"])
        self.assertEqual(self.libros[6]["formatos"], [])
        self.assertEqual(self.libros[1203]["formatos"][0][0], "EPUB")  # formato en minúsculas en Calibre

    def test_los_ficheros_existen(self):
        for l in self.libros.values():
            for _, fichero in l["formatos"]:
                self.assertTrue((self.bib / l["ruta"] / fichero).is_file(), fichero)

    def test_fichero_epub_para_versiones_antiguas(self):
        self.assertEqual(self.libros[1]["fichero"], self.libros[1]["formatos"][0][1])
        self.assertEqual(self.libros[4]["fichero"], "")

    def test_metadatos(self):
        l = self.libros[1]
        self.assertEqual((l["autores"], l["autor_orden"]), ("Ursula K. Le Guin", "Le Guin, Ursula K."))
        self.assertEqual((l["serie"], l["serie_indice"]), ("Terramar", 1))
        self.assertEqual(l["etiquetas"], "Clásicos, Fantasía")
        self.assertEqual((l["leido"], l["paginas"]), (1, 200))
        self.assertEqual((self.libros[2]["leido"], self.libros[2]["paginas"]), (0, None))
        self.assertIsNone(self.libros[5]["serie_indice"])
        self.assertEqual(self.libros[1203]["autores"], "Martin, Jr")

    def test_descripciones_por_trozos(self):
        d0 = leer_gz(self.salida / "descripciones" / "0000.json.gz")
        d2 = leer_gz(self.salida / "descripciones" / "0002.json.gz")
        self.assertIn("Un mago de Terramar", d0["1"])
        self.assertIn("1203", d2)

    def test_borra_trozos_viejos(self):
        viejo = self.salida / "descripciones" / "0099.json.gz"
        viejo.write_bytes(b"")
        generar_indice.exportar(self.bib, self.salida)
        self.assertFalse(viejo.exists())
        self.assertFalse(list(self.salida.rglob("*.tmp")))

    def test_sin_metadata(self):
        with self.assertRaises(FileNotFoundError):
            generar_indice.exportar(Path(self.tmp.name) / "no-existe", self.salida)


if __name__ == "__main__":
    unittest.main()
