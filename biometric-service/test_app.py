import io
import unittest
from unittest.mock import patch

import numpy as np
from fastapi import HTTPException
from PIL import Image

from app import decode, encode, normalize_avatar, vector_literal


class ImageTests(unittest.TestCase):
    def setUp(self):
        buffer = io.BytesIO()
        Image.new("RGB", (64, 64)).save(buffer, "PNG")
        self.data = buffer.getvalue()

    def test_normalized_avatar(self):
        self.assertTrue(normalize_avatar(self.data).startswith(b"\xff\xd8"))

    def test_bad_image(self):
        with self.assertRaises(HTTPException) as error:
            decode(b"not an image")
        self.assertEqual(error.exception.status_code, 415)

    def test_blank_image(self):
        with self.assertRaises(HTTPException) as error:
            encode(self.data)
        self.assertEqual(error.exception.detail, "FACE_NOT_FOUND")

    def test_multiple_faces_branch(self):
        with patch("app.face_recognition.face_locations", return_value=[(0, 1, 1, 0)] * 2):
            with self.assertRaises(HTTPException) as error:
                encode(self.data)
        self.assertEqual(error.exception.detail, "MULTIPLE_FACES_DETECTED")

    def test_vector_validation(self):
        self.assertEqual(len(vector_literal(np.ones(128)).strip("[]").split(",")), 128)
        for value in (np.zeros(128), np.ones(127), np.full(128, np.nan)):
            with self.assertRaises(HTTPException):
                vector_literal(value)


if __name__ == "__main__":
    unittest.main()
