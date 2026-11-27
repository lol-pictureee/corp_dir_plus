package api

import (
	"encoding/json"
	"errors"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

const employeeJoins = ` FROM employees e JOIN departments d ON d.id=e.department_id
	JOIN positions p ON p.id=e.position_id `

const employeeFields = `jsonb_build_object(
	'id',e.id,'first_name',e.first_name,'last_name',e.last_name,'middle_name',e.middle_name,
	'full_name',concat_ws(' ',e.last_name,e.first_name,nullif(e.middle_name,'')),
	'email',e.email,'phone',e.phone,'hire_date',e.hire_date,'internal_number',e.internal_number,
	'department_id',d.id,'department',d.name,'position_id',p.id,'position',p.title,
	'is_active',e.is_active,'is_verified',e.is_verified,
	'avatar_url',CASE WHEN e.is_active AND e.avatar_bytes IS NOT NULL
		AND e.avatar_expires_at>now() THEN '/api/employees/'||e.id||'/avatar' END)`

const privateFields = `jsonb_build_object('birth_date',e.birth_date,'address',e.address,
	'emergency_contact',e.emergency_contact,'education',e.education,'skills',e.skills,
	'telegram_username',e.telegram_username)`

const visibleEmployee = `($1::boolean OR e.is_active)
	AND ($2::boolean=false OR e.department_id=$3::uuid)`

func rowScope(actor principal) []any {
	return []any{actor.isHR(), actor.Role == "manager", actor.DepartmentID}
}

func (s *server) listEmployees(favoritesOnly bool) gin.HandlerFunc {
	return func(c *gin.Context) {
		actor := current(c)
		page, ok := intParam(c, "page", 1, 1, 100000)
		if !ok {
			return
		}
		size, ok := intParam(c, "page_size", 20, 1, 100)
		if !ok {
			return
		}
		search := strings.TrimSpace(c.Query("search"))
		if len(search) > 300 {
			fail(c, 400, "VALIDATION", "Поисковый запрос слишком длинный")
			return
		}
		var department, position, active any
		if value := c.Query("department_id"); value != "" {
			id, ok := parseID(c, value)
			if !ok {
				return
			}
			department = id
		}
		if value := c.Query("position_id"); value != "" {
			id, ok := parseID(c, value)
			if !ok {
				return
			}
			position = id
		}
		switch c.Query("is_active") {
		case "", "all":
		case "true":
			active = true
		case "false":
			active = false
		default:
			fail(c, 400, "VALIDATION", "Неверный фильтр статуса")
			return
		}
		order := map[string]string{
			"": "e.last_name,e.first_name,e.id", "name": "e.last_name,e.first_name,e.id",
			"-name": "e.last_name DESC,e.first_name DESC,e.id", "hire_date": "e.hire_date,e.id",
			"-hire_date": "e.hire_date DESC,e.id", "department": "d.name,e.last_name,e.id",
		}[c.Query("sort")]
		if order == "" {
			fail(c, 400, "VALIDATION", "Неизвестный порядок сортировки")
			return
		}
		query := `WITH filtered AS MATERIALIZED (
			SELECT ` + employeeFields + `||jsonb_build_object('favorite',f.employee_id IS NOT NULL) AS item,
				row_number() over (ORDER BY ` + order + `) AS ordinal` + employeeJoins + `
			LEFT JOIN favorites f ON f.employee_id=e.id AND f.user_id=$8
			WHERE ` + visibleEmployee + `
			AND ($4='' OR strpos(lower(concat_ws(' ',e.last_name,e.first_name,e.middle_name,
				e.email,e.internal_number,p.title)), lower($4))>0)
			AND ($5::uuid IS NULL OR e.department_id=$5)
			AND ($6::uuid IS NULL OR e.position_id=$6)
			AND ($7::boolean IS NULL OR e.is_active=$7)
			AND (NOT $9::boolean OR f.employee_id IS NOT NULL)
		) SELECT jsonb_build_object('items',coalesce((SELECT jsonb_agg(item ORDER BY ordinal)
			FROM (SELECT item,ordinal FROM filtered ORDER BY ordinal LIMIT $10 OFFSET $11) chunk),'[]'::jsonb),
			'page',$12::int,'page_size',$10::int,'total',(SELECT count(*) FROM filtered))`
		args := append(rowScope(actor), search, department, position, active, actor.ID, favoritesOnly, size, (page-1)*size, page)
		s.jsonQuery(c, query, args...)
	}
}

func intParam(c *gin.Context, name string, fallback, min, max int) (int, bool) {
	value := c.Query(name)
	if value == "" {
		return fallback, true
	}
	n, err := strconv.Atoi(value)
	if err != nil || n < min || n > max {
		fail(c, 400, "VALIDATION", "Недопустимое число в параметре "+name)
		return 0, false
	}
	return n, true
}

func (s *server) jsonQuery(c *gin.Context, query string, args ...any) {
	var result []byte
	if err := s.db.QueryRow(c.Request.Context(), query, args...).Scan(&result); err != nil {
		dbFailure(c, err)
		return
	}
	c.Data(200, "application/json", result)
}

func (s *server) employee(c *gin.Context) {
	id, ok := recordID(c)
	if !ok {
		return
	}
	actor := current(c)
	query := `SELECT ` + employeeFields + `
		||CASE WHEN $1 OR $5::boolean THEN ` + privateFields + ` ELSE '{}'::jsonb END
		||CASE WHEN $1 THEN jsonb_build_object('notes',e.notes) ELSE '{}'::jsonb END
		||jsonb_build_object('favorite',EXISTS(SELECT 1 FROM favorites WHERE user_id=$6 AND employee_id=e.id))
		` + employeeJoins + ` WHERE ` + visibleEmployee + ` AND e.id=$4`
	s.jsonQuery(c, query, append(rowScope(actor), id, actor.isSelf(id), actor.ID)...)
}

func (s *server) employeeAudit(c *gin.Context) {
	id, ok := recordID(c)
	if !ok {
		return
	}
	s.jsonQuery(c, `SELECT coalesce((SELECT jsonb_agg(to_jsonb(events) ORDER BY id DESC)
		FROM (SELECT id,operation,created_at FROM audit_logs WHERE object_id=e.id
			ORDER BY id DESC LIMIT 30) events), '[]'::jsonb)
		FROM employees e WHERE e.id=$1`, id)
}

var employeeWriteFields = []string{
	"first_name", "last_name", "middle_name", "email", "phone", "birth_date",
	"address", "emergency_contact", "hire_date", "internal_number", "department_id", "position_id",
	"skills", "education", "notes", "telegram_username", "is_verified",
}

func readObject(c *gin.Context, allowed []string) (map[string]json.RawMessage, bool) {
	var input map[string]json.RawMessage
	if !decodeJSON(c, &input) {
		return nil, false
	}
	known := make(map[string]bool, len(allowed))
	for _, name := range allowed {
		known[name] = true
	}
	if len(input) == 0 {
		fail(c, 400, "VALIDATION", "Заполните поля")
		return nil, false
	}
	for key := range input {
		if !known[key] {
			fail(c, 400, "VALIDATION", "Недопустимое поле запроса")
			return nil, false
		}
	}
	return input, true
}

func savePayload(c *gin.Context, input map[string]json.RawMessage) ([]byte, bool) {
	data, err := json.Marshal(input)
	if err != nil {
		fail(c, 400, "VALIDATION", "Проверьте поля запроса")
		return nil, false
	}
	return data, true
}

func (s *server) saveEmployee(c *gin.Context) {
	input, ok := readObject(c, employeeWriteFields)
	if !ok {
		return
	}
	for _, field := range employeeWriteFields {
		value, exists := input[field]
		if !exists || string(value) == "null" {
			continue
		}
		switch field {
		case "skills":
			var skills []string
			if err := json.Unmarshal(value, &skills); err != nil || len(skills) > 40 {
				fail(c, 400, "VALIDATION", "Навыки должны быть списком из не более чем 40 строк")
				return
			}
			for _, skill := range skills {
				if len(skill) > 200 || strings.TrimSpace(skill) == "" {
					fail(c, 400, "VALIDATION", "Укажите непустые названия навыков")
					return
				}
			}
		case "is_verified":
			var verified bool
			if err := json.Unmarshal(value, &verified); err != nil {
				fail(c, 400, "VALIDATION", "Неверный статус проверки")
				return
			}
		default:
			var valueString string
			if err := json.Unmarshal(value, &valueString); err != nil || len(valueString) > 4000 {
				fail(c, 400, "VALIDATION", "Проверьте текстовые поля")
				return
			}
			valueString = strings.TrimSpace(valueString)
			if field == "email" {
				valueString = strings.ToLower(valueString)
				if !validEmail(valueString) {
					fail(c, 400, "VALIDATION", "Укажите корректный служебный email")
					return
				}
			}
			if field == "birth_date" || field == "hire_date" {
				if _, err := parseDate(valueString); err != nil {
					fail(c, 400, "VALIDATION", "Укажите дату в формате ГГГГ-ММ-ДД")
					return
				}
			}
			normalized, err := json.Marshal(valueString)
			if err != nil {
				fail(c, 400, "VALIDATION", "Проверьте текстовые поля")
				return
			}
			input[field] = normalized
		}
	}
	data, ok := savePayload(c, input)
	if !ok {
		return
	}
	var id string
	status := 201
	if c.Param("id") != "" {
		id, ok = recordID(c)
		if !ok {
			return
		}
		status = 200
	}
	ctx := c.Request.Context()
	tx, err := s.db.Begin(ctx)
	if err != nil {
		dbFailure(c, err)
		return
	}
	defer tx.Rollback(ctx)
	if err := lockOrganization(c, tx); err != nil {
		dbFailure(c, err)
		return
	}
	if id == "" {
		err = tx.QueryRow(ctx, `INSERT INTO employees (
			first_name,last_name,middle_name,email,phone,birth_date,address,emergency_contact,
			hire_date,internal_number,department_id,position_id,skills,education,notes,telegram_username,is_verified)
			SELECT x.first_name,x.last_name,x.middle_name,x.email,x.phone,x.birth_date,x.address,x.emergency_contact,
				x.hire_date,x.internal_number,x.department_id,x.position_id,coalesce(x.skills,'[]'),
				x.education,x.notes,x.telegram_username,coalesce(x.is_verified,false)
			FROM jsonb_populate_record(NULL::employees,$1) x RETURNING id::text`, data).Scan(&id)
	} else {
		err = tx.QueryRow(ctx, `UPDATE employees e SET
			(first_name,last_name,middle_name,email,phone,birth_date,address,emergency_contact,
			hire_date,internal_number,department_id,position_id,skills,education,notes,telegram_username,is_verified,updated_at)=
			(SELECT x.first_name,x.last_name,x.middle_name,x.email,x.phone,x.birth_date,x.address,x.emergency_contact,
				x.hire_date,x.internal_number,x.department_id,x.position_id,x.skills,x.education,x.notes,
				x.telegram_username,x.is_verified,now() FROM jsonb_populate_record(e,$1) x)
			WHERE e.id=$2 RETURNING e.id::text`, data, id).Scan(&id)
	}
	var valid bool
	if err == nil {
		err = tx.QueryRow(ctx, `SELECT d.is_active AND p.is_active`+employeeJoins+`WHERE e.id=$1`, id).Scan(&valid)
	}
	if err == nil && !valid {
		fail(c, 409, "INACTIVE_ORGANIZATION", "Выберите действующие отдел и должность")
		return
	}
	if err == nil && status == 200 {
		_, err = tx.Exec(ctx, `UPDATE departments d SET manager_id=NULL,updated_at=now()
			FROM employees e WHERE e.id=$1 AND d.manager_id=e.id AND d.id<>e.department_id`, id)
	}
	if err == nil {
		err = audit(c, tx, "employee.save", id)
	}
	if err == nil {
		err = tx.Commit(ctx)
	}
	if err != nil {
		dbFailure(c, err)
		return
	}
	c.JSON(status, gin.H{"id": id})
}

func (s *server) deactivateEmployee(c *gin.Context) {
	id, ok := recordID(c)
	if !ok {
		return
	}
	ctx := c.Request.Context()
	tx, err := s.db.Begin(ctx)
	if err != nil {
		dbFailure(c, err)
		return
	}
	defer tx.Rollback(ctx)
	if err := lockOrganization(c, tx); err != nil {
		dbFailure(c, err)
		return
	}
	var hasAdmin bool
	err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM users
		WHERE employee_id=$1 AND role='admin' AND is_active)`, id).Scan(&hasAdmin)
	if err != nil {
		dbFailure(c, err)
		return
	}
	if hasAdmin {
		fail(c, 409, "ACTIVE_ADMIN_ACCOUNT", "Сначала отвяжите административную учётную запись от профиля")
		return
	}
	tag, err := tx.Exec(ctx, `UPDATE employees SET is_active=false,updated_at=now(),
		face_embedding=NULL,face_embedding_created_at=NULL,face_embedding_model_version=NULL,
		avatar_bytes=NULL,avatar_base64=NULL,avatar_expires_at=NULL WHERE id=$1`, id)
	if err == nil && tag.RowsAffected() == 0 {
		err = pgx.ErrNoRows
	}
	if err == nil {
		_, err = tx.Exec(ctx, `UPDATE biometric_consents SET status='revoked',revoked_at=now(),updated_at=now()
			WHERE employee_id=$1 AND status='granted'`, id)
	}
	if err == nil {
		_, err = tx.Exec(ctx, "UPDATE departments SET manager_id=NULL,updated_at=now() WHERE manager_id=$1", id)
	}
	if err == nil {
		_, err = tx.Exec(ctx, "DELETE FROM favorites WHERE employee_id=$1", id)
	}
	if err == nil {
		_, err = tx.Exec(ctx, "UPDATE users SET is_active=false,updated_at=now() WHERE employee_id=$1", id)
	}
	if err == nil {
		_, err = tx.Exec(ctx, "DELETE FROM sessions USING users WHERE sessions.user_id=users.id AND users.employee_id=$1", id)
	}
	if err == nil {
		err = audit(c, tx, "employee.deactivate", id)
	}
	if err == nil {
		err = tx.Commit(ctx)
	}
	if err != nil {
		dbFailure(c, err)
		return
	}
	c.Status(204)
}

func (s *server) favorite(c *gin.Context) {
	id, ok := recordID(c)
	if !ok {
		return
	}
	actor := current(c)
	ctx := c.Request.Context()
	if c.Request.Method == "DELETE" {
		if _, err := s.db.Exec(ctx, "DELETE FROM favorites WHERE user_id=$1 AND employee_id=$2", actor.ID, id); err != nil {
			dbFailure(c, err)
			return
		}
	} else {
		tx, err := s.db.Begin(ctx)
		if err != nil {
			dbFailure(c, err)
			return
		}
		defer tx.Rollback(ctx)
		var visible string
		err = tx.QueryRow(ctx, `SELECT e.id::text FROM employees e WHERE `+visibleEmployee+`
			AND e.is_active AND e.id=$4 FOR UPDATE`, append(rowScope(actor), id)...).Scan(&visible)
		if errors.Is(err, pgx.ErrNoRows) {
			dbFailure(c, err)
			return
		}
		if err == nil {
			_, err = tx.Exec(ctx, "INSERT INTO favorites VALUES($1,$2) ON CONFLICT DO NOTHING", actor.ID, id)
		}
		if err == nil {
			err = tx.Commit(ctx)
		}
		if err != nil {
			dbFailure(c, err)
			return
		}
	}
	c.Status(204)
}
