"""Internal image and face processing API."""

import hmac
import io
import os
import time
import warnings
from contextlib import asynccontextmanager
from functools import partial
from uuid import UUID

import face_recognition
import numpy as np
from fastapi import FastAPI, HTTPException, Request
from PIL import Image, ImageOps, UnidentifiedImageError
from psycopg import Error as DatabaseError
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool, PoolTimeout
from starlette.concurrency import run_in_threadpool
from starlette.responses import JSONResponse, Response

MAX_BYTES = 5 * 1024 * 1024
Image.MAX_IMAGE_PIXELS = 12_000_000
warnings.simplefilter("error", Image.DecompressionBombWarning)


@asynccontextmanager
async def lifespan(app):
    app.state.token = os.environ["BIOMETRIC_TOKEN"].encode()
    if len(app.state.token) < 24:
        raise RuntimeError("BIOMETRIC_TOKEN must contain at least 24 bytes")
    app.state.model = os.getenv("FACE_MODEL_VERSION", "dlib-resnet-v1")
    with ConnectionPool(
        os.environ["DATABASE_URL"], min_size=1, max_size=4, timeout=3,
        kwargs={"row_factory": dict_row, "options": "-c statement_timeout=5000"},
    ) as pool:
        app.state.pool = pool
        yield


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.exception_handler(PoolTimeout)
@app.exception_handler(DatabaseError)
async def pool_timeout(_request, _error):
    return JSONResponse({"detail": "DATABASE_UNAVAILABLE"}, status_code=503)


def authorize(request):
    supplied = request.headers.get("authorization", "").encode()
    if not hmac.compare_digest(supplied, b"Bearer " + app.state.token):
        raise HTTPException(403, "SERVICE_ACCESS_DENIED")


async def read_image(request):
    authorize(request)
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > MAX_BYTES:
            raise HTTPException(413, "FILE_TOO_LARGE")
        data.extend(chunk)
    return data


def decode(data):
    try:
        with Image.open(io.BytesIO(data)) as source:
            if source.format not in {"JPEG", "PNG", "WEBP"}:
                raise HTTPException(415, "UNSUPPORTED_IMAGE")
            if getattr(source, "n_frames", 1) != 1:
                raise HTTPException(415, "UNSUPPORTED_IMAGE")
            return ImageOps.exif_transpose(source).convert("RGB")
    except (Image.DecompressionBombError, Image.DecompressionBombWarning) as error:
        raise HTTPException(413, "IMAGE_TOO_LARGE") from error
    except (UnidentifiedImageError, OSError, ValueError) as error:
        raise HTTPException(415, "INVALID_IMAGE") from error


def vector_literal(vector):
    if vector.shape != (128,) or not np.isfinite(vector).all() or np.linalg.norm(vector) <= 0:
        raise HTTPException(422, "INVALID_EMBEDDING")
    return "[" + ",".join(map(str, vector.astype(np.float32))) + "]"


def encode(data):
    image = decode(data)
    image.thumbnail((1600, 1600))
    pixels = np.asarray(image)
    locations = face_recognition.face_locations(pixels, number_of_times_to_upsample=0)
    if not locations:
        raise HTTPException(422, "FACE_NOT_FOUND")
    if len(locations) != 1:
        raise HTTPException(422, "MULTIPLE_FACES_DETECTED")
    vectors = face_recognition.face_encodings(pixels, known_face_locations=locations)
    if len(vectors) != 1:
        raise HTTPException(422, "INVALID_EMBEDDING")
    return vector_literal(vectors[0])


def normalize_avatar(data):
    image = decode(data)
    image.thumbnail((512, 512))
    output = io.BytesIO()
    image.save(output, "JPEG", quality=88)
    return output.getvalue()


@app.get("/health")
def health():
    with app.state.pool.connection() as conn:
        conn.execute("SELECT 1")
    return {"status": "ok"}


@app.post("/internal/avatar")
async def avatar(request: Request):
    data = await read_image(request)
    clean = await run_in_threadpool(normalize_avatar, data)
    return Response(clean, media_type="image/jpeg")


CONSENT = """
    SELECT 1 FROM biometric_consents c
    WHERE c.employee_id=e.id AND c.scope='face_search'
      AND c.status='granted' AND c.expires_at>clock_timestamp()
"""


def write_embedding(employee_id, data):
    with app.state.pool.connection() as conn:
        row = conn.execute(
            """SELECT c.updated_at FROM employees e JOIN biometric_consents c ON c.employee_id=e.id
                WHERE e.id=%s AND e.is_active AND c.scope='face_search'
                  AND c.status='granted' AND c.expires_at>clock_timestamp()""",
            (employee_id,),
        ).fetchone()
    if not row:
        raise HTTPException(403, "CONSENT_REQUIRED")
    vector = encode(data)
    with app.state.pool.connection() as conn:
        # Consent writes and template writes serialize on the employee row.
        conn.execute("SELECT id FROM employees WHERE id=%s FOR UPDATE", (employee_id,))
        row = conn.execute(
            f"""UPDATE employees e SET face_embedding=%s::vector,
                face_embedding_created_at=now(), face_embedding_model_version=%s
                WHERE id=%s AND is_active AND EXISTS ({CONSENT} AND c.updated_at=%s)
                RETURNING face_embedding_created_at,face_embedding_model_version""",
            (vector, app.state.model, employee_id, row["updated_at"]),
        ).fetchone()
        if not row:
            raise HTTPException(403, "CONSENT_REQUIRED")
    return {"success": True, **row}


@app.post("/api/v1/employees/create-embedding")
async def create_embedding(request: Request, employee_id: UUID):
    data = await read_image(request)
    return await run_in_threadpool(write_embedding, employee_id, data)


def search(data, threshold, max_results, department_id):
    start = time.perf_counter()
    vector = encode(data)
    # Materialize eligible scores and sort exactly, including at a threshold boundary.
    with app.state.pool.connection() as conn:
        results = conn.execute(
            f"""WITH eligible AS MATERIALIZED (
                SELECT e.id AS employee_id,
                    least(1,1-(e.face_embedding <=> %s::vector)) AS similarity
                FROM employees e WHERE e.is_active AND e.face_embedding IS NOT NULL
                    AND e.face_embedding_model_version=%s AND EXISTS ({CONSENT})
                    AND vector_norm(e.face_embedding)>0
                    AND (%s::uuid IS NULL OR e.department_id=%s::uuid)
            )
            SELECT employee_id,similarity FROM eligible WHERE similarity >= %s
            ORDER BY similarity DESC,employee_id LIMIT %s""",
            (vector, app.state.model, department_id, department_id, threshold, max_results),
        ).fetchall()
    for row in results:
        row["match_percentage"] = round(100 * row["similarity"], 2)
        row["metric"] = "cosine_similarity"
    return {
        "success": True, "results": results, "total_found": len(results),
        "search_time_ms": round((time.perf_counter() - start) * 1000, 2),
    }


@app.post("/api/v1/employees/search-by-photo")
async def photo_search(
    request: Request, threshold: float = .8, max_results: int = 5, department_id: UUID | None = None,
):
    data = await read_image(request)
    if not (0 <= threshold <= 1 and 1 <= max_results <= 20):
        raise HTTPException(400, "INVALID_SEARCH_PARAMETERS")
    return await run_in_threadpool(partial(search, data, threshold, max_results, department_id))


@app.get("/api/v1/employees/{employee_id}")
def status(request: Request, employee_id: UUID):
    authorize(request)
    with app.state.pool.connection() as conn:
        row = conn.execute(
            """SELECT face_embedding IS NOT NULL AS has_template,
                face_embedding_created_at,face_embedding_model_version
                FROM employees WHERE id=%s""", (employee_id,),
        ).fetchone()
    if not row:
        raise HTTPException(404, "NOT_FOUND")
    return row
