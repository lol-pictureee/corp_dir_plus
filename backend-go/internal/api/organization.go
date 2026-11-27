package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

func parseDate(value string) (time.Time, error) { return time.Parse(time.DateOnly, value) }

func lockOrganization(c *gin.Context, tx pgx.Tx) error {
	_, err := tx.Exec(c.Request.Context(), "SELECT pg_advisory_xact_lock(20170819)")
	return err
}

type organization struct {
	label, allowedFields, insert, update, dependencies, privateKeys, extra string
}

var organizations = map[string]organization{
	"departments": {
		label: "name", allowedFields: "name description manager_id budget location parent_department_id",
		insert: `INSERT INTO departments(name,description,manager_id,budget,location,parent_department_id)
			SELECT x.name,x.description,x.manager_id,x.budget,x.location,x.parent_department_id
			FROM jsonb_populate_record(NULL::departments,$1) x RETURNING id::text`,
		update: `UPDATE departments o SET (name,description,manager_id,budget,location,parent_department_id,updated_at)
			=(SELECT x.name,x.description,x.manager_id,x.budget,x.location,x.parent_department_id,now()
				FROM jsonb_populate_record(o,$1) x) WHERE o.id=$2 AND o.is_active RETURNING o.id::text`,
		dependencies: `SELECT EXISTS(SELECT 1 FROM employees WHERE department_id=$1 AND is_active)
			OR EXISTS(SELECT 1 FROM departments WHERE parent_department_id=$1 AND is_active)`,
		privateKeys: "ARRAY['budget']",
		extra: `||jsonb_build_object('employee_count',(SELECT count(*) FROM employees e
			WHERE e.department_id=o.id AND e.is_active AND (NOT $2::boolean OR o.id=$3::uuid)))`,
	},
	"positions": {
		label: "title", allowedFields: "title description level salary_range_min salary_range_max",
		insert: `INSERT INTO positions(title,description,level,salary_range_min,salary_range_max)
			SELECT x.title,x.description,x.level,x.salary_range_min,x.salary_range_max
			FROM jsonb_populate_record(NULL::positions,$1) x RETURNING id::text`,
		update: `UPDATE positions o SET (title,description,level,salary_range_min,salary_range_max,updated_at)
			=(SELECT x.title,x.description,x.level,x.salary_range_min,x.salary_range_max,now()
				FROM jsonb_populate_record(o,$1) x) WHERE o.id=$2 AND o.is_active RETURNING o.id::text`,
		dependencies: "SELECT EXISTS(SELECT 1 FROM employees WHERE position_id=$1 AND is_active)",
		privateKeys:  "ARRAY['salary_range_min','salary_range_max']",
	},
}

func (s *server) listOrganization(catalog string) gin.HandlerFunc {
	spec := organizations[catalog]
	return func(c *gin.Context) {
		actor := current(c)
		args := rowScope(actor)
		selectItem := `SELECT (CASE WHEN $1::boolean THEN to_jsonb(o)
			ELSE to_jsonb(o)-` + spec.privateKeys + ` END)` + spec.extra +
			` AS item FROM ` + catalog + ` o WHERE o.is_active`
		if catalog == "positions" {
			args = args[:1]
		}
		if c.Param("id") != "" {
			id, ok := recordID(c)
			if !ok {
				return
			}
			s.jsonQuery(c, selectItem+" AND o.id=$"+map[string]string{"positions": "2", "departments": "4"}[catalog],
				append(args, id)...)
			return
		}
		s.jsonQuery(c, "SELECT coalesce(jsonb_agg(item ORDER BY item->>'"+spec.label+
			"',item->>'id'),'[]'::jsonb) FROM ("+selectItem+") found", args...)
	}
}

func (s *server) saveOrganization(catalog string) gin.HandlerFunc {
	spec := organizations[catalog]
	return func(c *gin.Context) {
		input, ok := readObject(c, strings.Fields(spec.allowedFields))
		if !ok {
			return
		}
		if value, exists := input[spec.label]; exists {
			var label string
			if err := json.Unmarshal(value, &label); err != nil || strings.TrimSpace(label) == "" {
				fail(c, 400, "VALIDATION", "Введите название")
				return
			}
		}
		data, ok := savePayload(c, input)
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
		var id string
		status := http.StatusCreated
		if c.Param("id") != "" {
			id, ok = recordID(c)
			if !ok {
				return
			}
			err = tx.QueryRow(ctx, spec.update, data, id).Scan(&id)
			status = http.StatusOK
		} else {
			err = tx.QueryRow(ctx, spec.insert, data).Scan(&id)
		}
		if err == nil && catalog == "departments" {
			var bad bool
			err = tx.QueryRow(ctx, `WITH RECURSIVE ancestors AS (
				SELECT parent_department_id AS id FROM departments WHERE id=$1
				UNION SELECT d.parent_department_id FROM departments d JOIN ancestors a ON a.id=d.id
			) SELECT EXISTS(SELECT 1 FROM ancestors WHERE id=$1)
				OR EXISTS(SELECT 1 FROM ancestors a JOIN departments d ON d.id=a.id WHERE NOT d.is_active)
				OR EXISTS(SELECT 1 FROM departments d JOIN employees e ON d.manager_id=e.id WHERE d.id=$1
					AND (NOT e.is_active OR e.department_id<>d.id))`, id).Scan(&bad)
			if err == nil && bad {
				fail(c, 409, "ORGANIZATION_CONFLICT", "Проверьте иерархию и принадлежность руководителя к отделу")
				return
			}
		}
		if err == nil {
			err = audit(c, tx, catalog+".save", id)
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
}

func (s *server) deleteOrganization(catalog string) gin.HandlerFunc {
	spec := organizations[catalog]
	return func(c *gin.Context) {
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
		var inUse bool
		if err := tx.QueryRow(ctx, spec.dependencies, id).Scan(&inUse); err != nil {
			dbFailure(c, err)
			return
		}
		if inUse {
			fail(c, 409, "IN_USE", "С записью связаны действующие сотрудники или подразделения")
			return
		}
		tag, err := tx.Exec(ctx, "UPDATE "+catalog+" SET is_active=false,updated_at=now() WHERE id=$1", id)
		if err == nil && tag.RowsAffected() == 0 {
			err = pgx.ErrNoRows
		}
		if err == nil {
			err = audit(c, tx, catalog+".deactivate", id)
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
}
