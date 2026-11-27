package api

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"net/http"
	"net/mail"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"golang.org/x/crypto/bcrypt"
)

const sessionCookie = "corp_dir_plus_session"

type principal struct {
	ID           string  `json:"id"`
	Email        string  `json:"email"`
	Role         string  `json:"role"`
	EmployeeID   *string `json:"employee_id"`
	DepartmentID *string `json:"-"`
	BioSearch    bool    `json:"biometric_search"`
	BioManage    bool    `json:"biometric_manage"`
}

type accountInput struct {
	Email      string  `json:"email"`
	Password   string  `json:"password"`
	Role       string  `json:"role"`
	EmployeeID *string `json:"employee_id"`
	BioSearch  bool    `json:"biometric_search"`
	BioManage  bool    `json:"biometric_manage"`
	Active     bool    `json:"is_active"`
}

func validEmail(value string) bool {
	address, err := mail.ParseAddress(value)
	return err == nil && address.Address == value && len(value) <= 255
}

func (p principal) isHR() bool { return p.Role == "admin" || p.Role == "hr" }

func (p principal) isSelf(id string) bool { return p.EmployeeID != nil && *p.EmployeeID == id }

func current(c *gin.Context) principal { return c.MustGet("principal").(principal) }

func forbidden(c *gin.Context) { fail(c, 403, "FORBIDDEN", "Недостаточно прав") }

func requireAdmin(c *gin.Context) {
	if current(c).Role != "admin" {
		forbidden(c)
	}
}

func requireHR(c *gin.Context) {
	if !current(c).isHR() {
		forbidden(c)
	}
}

func (s *server) bootstrap(ctx context.Context) error {
	hash, err := bcrypt.GenerateFromPassword([]byte(s.cfg.AdminPassword), 12)
	if err != nil {
		return errors.New("cannot hash bootstrap password")
	}
	s.dummyHash = hash
	if _, err := s.db.Exec(ctx, `INSERT INTO users(email,password_hash,role,biometric_search,biometric_manage)
		SELECT $1,$2,'admin',$3,$3 WHERE NOT EXISTS(SELECT 1 FROM users)
		ON CONFLICT DO NOTHING`, s.cfg.AdminEmail, string(hash), s.cfg.AdminBiometrics); err != nil {
		return errors.New("cannot bootstrap admin account; check migrations and database configuration")
	}
	return nil
}

func (s *server) authenticate(c *gin.Context) {
	raw, err := c.Cookie(sessionCookie)
	if err != nil || len(raw) != 43 {
		fail(c, 401, "AUTH_REQUIRED", "Войдите в систему")
		return
	}
	hash := sha256.Sum256([]byte(raw))
	var actor principal
	err = s.db.QueryRow(c.Request.Context(), `SELECT u.id::text,u.email,u.role,
		e.id::text,e.department_id::text,u.biometric_search,u.biometric_manage
		FROM sessions s JOIN users u ON u.id=s.user_id
		LEFT JOIN employees e ON e.id=u.employee_id AND e.is_active
		WHERE s.token_hash=$1 AND s.expires_at>now() AND u.is_active`, hash[:]).
		Scan(&actor.ID, &actor.Email, &actor.Role, &actor.EmployeeID,
			&actor.DepartmentID, &actor.BioSearch, &actor.BioManage)
	if errors.Is(err, pgx.ErrNoRows) {
		fail(c, 401, "AUTH_REQUIRED", "Срок действия сессии истёк")
		return
	}
	if err != nil {
		dbFailure(c, err)
		return
	}
	c.Set("session_hash", hash)
	c.Set("principal", actor)
}

func (s *server) cookie(c *gin.Context, value string, age int) {
	http.SetCookie(c.Writer, &http.Cookie{
		Name: sessionCookie, Value: value, Path: "/", MaxAge: age, HttpOnly: true,
		SameSite: http.SameSiteStrictMode, Secure: strings.HasPrefix(s.cfg.Origin, "https://"),
	})
}

func (s *server) login(c *gin.Context) {
	if !s.loginCap.Allow() {
		c.Header("Retry-After", "2")
		fail(c, 429, "RATE_LIMIT", "Слишком много попыток. Повторите позже")
		return
	}
	var input struct {
		Email    string `json:"email"`
		Password string `json:"password"`
	}
	if !decodeJSON(c, &input) {
		return
	}
	if len(input.Password) > 72 || !validEmail(strings.TrimSpace(input.Email)) {
		fail(c, 401, "INVALID_CREDENTIALS", "Неверная почта или пароль")
		return
	}
	ctx := c.Request.Context()
	var id, hash string
	err := s.db.QueryRow(ctx, `SELECT id::text,password_hash FROM users
		WHERE lower(email)=lower($1) AND is_active`, strings.TrimSpace(input.Email)).Scan(&id, &hash)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		dbFailure(c, err)
		return
	}
	if id == "" {
		hash = string(s.dummyHash)
	}
	if passwordErr := bcrypt.CompareHashAndPassword([]byte(hash), []byte(input.Password)); passwordErr != nil || id == "" {
		fail(c, 401, "INVALID_CREDENTIALS", "Неверная почта или пароль")
		return
	}
	random := make([]byte, 32)
	if _, err := rand.Read(random); err != nil {
		fail(c, 500, "INTERNAL_ERROR", "Не удалось создать сессию")
		return
	}
	value := base64.RawURLEncoding.EncodeToString(random)
	digest := sha256.Sum256([]byte(value))
	tx, err := s.db.Begin(ctx)
	if err != nil {
		dbFailure(c, err)
		return
	}
	defer tx.Rollback(ctx)
	tag, err := tx.Exec(ctx, `UPDATE users SET last_login_at=now()
		WHERE id=$1 AND is_active AND password_hash=$2`, id, hash)
	if err != nil {
		dbFailure(c, err)
		return
	}
	if tag.RowsAffected() == 0 {
		fail(c, 401, "INVALID_CREDENTIALS", "Данные учётной записи изменились")
		return
	}
	if _, err := tx.Exec(ctx, "DELETE FROM sessions WHERE expires_at<=now()"); err != nil {
		dbFailure(c, err)
		return
	}
	if previous, err := c.Cookie(sessionCookie); err == nil {
		old := sha256.Sum256([]byte(previous))
		if _, err := tx.Exec(ctx, "DELETE FROM sessions WHERE token_hash=$1", old[:]); err != nil {
			dbFailure(c, err)
			return
		}
	}
	if _, err := tx.Exec(ctx, "INSERT INTO sessions VALUES($1,$2,now()+interval '8 hours')", digest[:], id); err != nil {
		dbFailure(c, err)
		return
	}
	if err := tx.Commit(ctx); err != nil {
		dbFailure(c, err)
		return
	}
	s.cookie(c, value, int((8*time.Hour)/time.Second))
	c.JSON(200, gin.H{"success": true})
}

func (s *server) logout(c *gin.Context) {
	hash := c.MustGet("session_hash").([32]byte)
	if _, err := s.db.Exec(c.Request.Context(), "DELETE FROM sessions WHERE token_hash=$1", hash[:]); err != nil {
		dbFailure(c, err)
		return
	}
	s.cookie(c, "", -1)
	c.Status(204)
}

func (s *server) listUsers(c *gin.Context) {
	var data []byte
	err := s.db.QueryRow(c.Request.Context(), `SELECT coalesce(jsonb_agg(
		to_jsonb(u)-'password_hash' ORDER BY u.email),'[]'::jsonb) FROM users u`).Scan(&data)
	if err != nil {
		dbFailure(c, err)
		return
	}
	c.Data(200, "application/json", data)
}

func (s *server) createUser(c *gin.Context) { s.saveUser(c, "") }

func (s *server) updateUser(c *gin.Context) {
	if id, ok := recordID(c); ok {
		s.saveUser(c, id)
	}
}

func (s *server) saveUser(c *gin.Context, id string) {
	var input accountInput
	if !decodeJSON(c, &input) {
		return
	}
	switch input.Role {
	case "admin", "hr", "manager", "employee", "security":
	default:
		fail(c, 400, "VALIDATION", "Выберите роль")
		return
	}
	input.Email = strings.ToLower(strings.TrimSpace(input.Email))
	if !validEmail(input.Email) || (id == "" && input.Password == "") ||
		(input.Password != "" && (len(input.Password) < 14 || len(input.Password) > 72)) ||
		(input.Role == "manager" && input.Active && input.EmployeeID == nil) ||
		(input.BioSearch && input.Role == "employee") ||
		(input.BioManage && input.Role != "hr" && input.Role != "admin") {
		fail(c, 400, "VALIDATION", "Проверьте почту, пароль и привязку к сотруднику")
		return
	}
	if id == current(c).ID && (input.Role != "admin" || !input.Active) {
		fail(c, 409, "CONFLICT", "Нельзя снять собственные административные права")
		return
	}
	var hash string
	if input.Password != "" {
		value, err := bcrypt.GenerateFromPassword([]byte(input.Password), 12)
		if err != nil {
			fail(c, 500, "INTERNAL_ERROR", "Не удалось сохранить пароль")
			return
		}
		hash = string(value)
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
	if input.Active && input.EmployeeID != nil {
		var active bool
		err := tx.QueryRow(ctx, "SELECT is_active FROM employees WHERE id=$1", *input.EmployeeID).Scan(&active)
		if err != nil {
			dbFailure(c, err)
			return
		}
		if !active {
			fail(c, 409, "INACTIVE_EMPLOYEE", "Для активной учётной записи выберите действующего сотрудника")
			return
		}
	}
	status := 201
	if id == "" {
		err = tx.QueryRow(ctx, `INSERT INTO users(email,password_hash,role,employee_id,biometric_search,
			biometric_manage,is_active) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id::text`,
			input.Email, hash, input.Role, input.EmployeeID, input.BioSearch, input.BioManage, input.Active).Scan(&id)
	} else {
		status = 200
		err = tx.QueryRow(ctx, `UPDATE users SET email=$1,password_hash=coalesce(nullif($2,''),password_hash),
			role=$3,employee_id=$4,biometric_search=$5,biometric_manage=$6,is_active=$7,updated_at=now()
			WHERE id=$8 RETURNING id::text`, input.Email, hash, input.Role, input.EmployeeID,
			input.BioSearch, input.BioManage, input.Active, id).Scan(&id)
		if err == nil && (hash != "" || !input.Active) {
			_, err = tx.Exec(ctx, "DELETE FROM sessions WHERE user_id=$1", id)
		}
	}
	if err == nil {
		err = audit(c, tx, "user.save", id)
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

func audit(c *gin.Context, tx pgx.Tx, operation, id string) error {
	_, err := tx.Exec(c.Request.Context(), `INSERT INTO audit_logs(actor_id,operation,object_id,outcome,request_id)
		VALUES($1,$2,$3,'success',$4)`, current(c).ID, operation, id, c.GetString("request_id"))
	return err
}
