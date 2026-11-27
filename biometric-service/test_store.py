"""Tests the production SQL and runtime DB role with explicit synthetic inputs."""

import os
import unittest
from unittest.mock import patch
from uuid import UUID

import numpy as np
from fastapi import HTTPException
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

from app import app, search, vector_literal, write_embedding


def fixture(n):
    return UUID(f"d0000000-0000-4000-8000-00000000000{n}")


@unittest.skipUnless(os.getenv("TEST_BIOMETRIC_STORE") == "1", "requires explicit integration fixtures")
class StoreTests(unittest.TestCase):
    def test_model_scope_permissions_and_exact_order(self):
        with ConnectionPool(
            os.environ["DATABASE_URL"], min_size=1, max_size=2,
            kwargs={"row_factory": dict_row},
        ) as pool:
            self.addCleanup(setattr, app.state, "pool", None)
            app.state.pool = pool
            app.state.model = "integration-v1"
            data = np.zeros(128, dtype=np.float32)
            data[0] = 1
            with patch("app.encode", return_value=vector_literal(data)):
                updated = write_embedding(fixture(1), b"")
                self.assertEqual(updated["face_embedding_model_version"], "integration-v1")
                result = search(b"", .5, 5, fixture(5))
                self.assertEqual([row["employee_id"] for row in result["results"]], [fixture(1), fixture(2)])
                self.assertEqual([row["match_percentage"] for row in result["results"]], [100.0, 80.0])
                self.assertEqual(search(b"", .5, 5, fixture(6))["results"], [])
                self.assertEqual(search(b"", .9, 1, fixture(5))["total_found"], 1)
                with self.assertRaises(HTTPException) as error:
                    write_embedding(fixture(4), b"")
                self.assertEqual(error.exception.detail, "CONSENT_REQUIRED")


if __name__ == "__main__":
    unittest.main()
