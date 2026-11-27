BEGIN;
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE departments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name varchar(255) NOT NULL CHECK (btrim(name) <> ''),
    description text,
    manager_id uuid,
    budget numeric(18,2) CHECK (budget >= 0),
    location varchar(255),
    parent_department_id uuid REFERENCES departments(id),
    is_active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX department_name_active ON departments(lower(name)) WHERE is_active;
CREATE TABLE positions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    title varchar(255) NOT NULL CHECK (btrim(title) <> ''),
    description text,
    level integer NOT NULL CHECK (level > 0),
    salary_range_min numeric(18,2) CHECK (salary_range_min >= 0),
    salary_range_max numeric(18,2) CHECK (salary_range_max >= salary_range_min AND salary_range_max >= 0),
    is_active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX position_title_active ON positions(lower(title)) WHERE is_active;

CREATE TABLE employees (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    first_name varchar(100) NOT NULL CHECK (btrim(first_name) <> ''),
    last_name varchar(100) NOT NULL CHECK (btrim(last_name) <> ''),
    middle_name varchar(100),
    email varchar(255) NOT NULL,
    phone varchar(20),
    birth_date date,
    address text,
    emergency_contact varchar(255),
    hire_date date NOT NULL,
    internal_number varchar(20) NOT NULL CHECK (btrim(internal_number) <> ''),
    department_id uuid NOT NULL REFERENCES departments(id),
    position_id uuid NOT NULL REFERENCES positions(id),
    avatar_base64 text,
    avatar_bytes bytea,
    avatar_expires_at timestamptz,
    skills jsonb NOT NULL DEFAULT '[]' CHECK (
        jsonb_typeof(skills) = 'array'
        AND NOT jsonb_path_exists(skills, '$[*] ? (@.type() != "string")')
    ),
    education text,
    notes text,
    telegram_username varchar(100),
    is_verified boolean NOT NULL DEFAULT false,
    is_online boolean NOT NULL DEFAULT false,
    last_seen_at timestamptz,
    is_active boolean NOT NULL DEFAULT true,
    face_embedding vector(128),
    face_embedding_created_at timestamptz,
    face_embedding_model_version varchar(50),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE departments ADD FOREIGN KEY (manager_id) REFERENCES employees(id);
CREATE UNIQUE INDEX employee_email_active ON employees (lower(email)) WHERE is_active;
CREATE INDEX employees_last_name ON employees(last_name);
CREATE INDEX employees_department ON employees(department_id);
CREATE INDEX employees_position ON employees(position_id);
CREATE INDEX employees_active ON employees(is_active);
CREATE INDEX employees_hire_date ON employees(hire_date);
CREATE INDEX idx_employees_face_embedding_cosine ON employees USING hnsw(face_embedding vector_cosine_ops) WHERE is_active;
CREATE INDEX idx_employees_face_embedding_l2 ON employees USING hnsw(face_embedding vector_l2_ops) WHERE is_active;

CREATE TABLE users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id uuid UNIQUE REFERENCES employees(id),
    email varchar(255) NOT NULL,
    password_hash text NOT NULL,
    role text NOT NULL CHECK(role IN ('admin','hr','manager','employee','security')),
    biometric_search boolean NOT NULL DEFAULT false,
    biometric_manage boolean NOT NULL DEFAULT false,
    is_active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    last_login_at timestamptz
);
CREATE UNIQUE INDEX users_email ON users(lower(email));
CREATE TABLE sessions (
    token_hash bytea PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_expires ON sessions(expires_at);
CREATE TABLE audit_logs (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    actor_id uuid REFERENCES users(id),
    operation text NOT NULL,
    object_id uuid,
    outcome text NOT NULL,
    request_id uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE biometric_consents (
    employee_id uuid NOT NULL REFERENCES employees(id),
    scope text NOT NULL CHECK(scope IN ('avatar','face_search')),
    legal_basis text NOT NULL CHECK (btrim(legal_basis) <> ''),
    status text NOT NULL CHECK(status IN ('granted','revoked')),
    granted_at timestamptz NOT NULL,
    revoked_at timestamptz,
    expires_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(employee_id,scope)
);
CREATE TABLE biometric_processing_events (
    request_id uuid PRIMARY KEY,
    actor_id uuid NOT NULL REFERENCES users(id),
    operation text NOT NULL,
    outcome text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE favorites (
    user_id uuid REFERENCES users(id) ON DELETE CASCADE,
    employee_id uuid REFERENCES employees(id) ON DELETE CASCADE,
    PRIMARY KEY(user_id,employee_id)
);
COMMIT;
