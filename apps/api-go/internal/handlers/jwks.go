package handlers

import (
	"context"
	"crypto"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/permaneo/permaplan-api/internal/models"
)

const (
	defaultGoogleJWKSURL = "https://www.googleapis.com/oauth2/v3/certs"
	defaultJWKSCacheTTL  = 6 * time.Hour
)

var (
	errNotJWTFormat      = errors.New("credential is not a 3-part JWT")
	errJWKSFetchFailed   = errors.New("failed to fetch Google JWKS certs")
	errJWKSKeyNotFound   = errors.New("matching RSA public key not found in JWKS")
	errJWTInvalidToken   = errors.New("invalid Google ID Token")
)

type jwksDocument struct {
	Keys []jwkKey `json:"keys"`
}

type jwkKey struct {
	Kty string `json:"kty"`
	Kid string `json:"kid"`
	Alg string `json:"alg"`
	Use string `json:"use"`
	N   string `json:"n"`
	E   string `json:"e"`
}

type jwtHeader struct {
	Alg string `json:"alg"`
	Kid string `json:"kid"`
	Typ string `json:"typ"`
}

type googleIDTokenClaims struct {
	Iss           string `json:"iss"`
	Aud           string `json:"aud"`
	Sub           string `json:"sub"`
	Email         string `json:"email"`
	EmailVerified any    `json:"email_verified"`
	Name          string `json:"name"`
	Exp           int64  `json:"exp"`
	Iat           int64  `json:"iat"`
}

// GoogleJWKSCache caches Google OIDC RSA public keys in memory (TTL 6h)
// and validates RS256 ID Tokens locally using Go's stdlib crypto/rsa.
type GoogleJWKSCache struct {
	mu          sync.RWMutex
	jwksURL     string
	ttl         time.Duration
	keys        map[string]*rsa.PublicKey
	fetchedAt   time.Time
	httpClient  *http.Client
}

func NewGoogleJWKSCache(jwksURL string) *GoogleJWKSCache {
	url := strings.TrimSpace(jwksURL)
	if url == "" {
		url = defaultGoogleJWKSURL
	}
	return &GoogleJWKSCache{
		jwksURL: url,
		ttl:     defaultJWKSCacheTTL,
		keys:    make(map[string]*rsa.PublicKey),
		httpClient: &http.Client{
			Timeout: 5 * time.Second,
		},
	}
}

// ParseJWKSRSAKeys parses a Google JWKS JSON document into a map of kid -> *rsa.PublicKey.
func ParseJWKSRSAKeys(data []byte) (map[string]*rsa.PublicKey, error) {
	var doc jwksDocument
	if err := json.Unmarshal(data, &doc); err != nil {
		return nil, fmt.Errorf("parse JWKS json: %w", err)
	}
	parsed := make(map[string]*rsa.PublicKey, len(doc.Keys))
	for _, k := range doc.Keys {
		if k.Kty != "RSA" || k.Kid == "" || k.N == "" || k.E == "" {
			continue
		}
		nBytes, err := base64.RawURLEncoding.DecodeString(k.N)
		if err != nil || len(nBytes) == 0 {
			continue
		}
		eBytes, err := base64.RawURLEncoding.DecodeString(k.E)
		if err != nil || len(eBytes) == 0 || len(eBytes) > 8 {
			continue
		}
		var expInt int
		for _, b := range eBytes {
			expInt = (expInt << 8) | int(b)
		}
		if expInt <= 1 {
			continue
		}
		n := new(big.Int).SetBytes(nBytes)
		parsed[k.Kid] = &rsa.PublicKey{
			N: n,
			E: expInt,
		}
	}
	if len(parsed) == 0 {
		return nil, errors.New("no valid RSA keys found in JWKS payload")
	}
	return parsed, nil
}

// SetKeysForTest injects RSA public keys directly into the cache (useful for deterministic offline tests).
func (c *GoogleJWKSCache) SetKeysForTest(keys map[string]*rsa.PublicKey, fetchedAt time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	copied := make(map[string]*rsa.PublicKey, len(keys))
	for k, v := range keys {
		copied[k] = v
	}
	c.keys = copied
	c.fetchedAt = fetchedAt
}

func (c *GoogleJWKSCache) getKey(ctx context.Context, kid string, now time.Time) (*rsa.PublicKey, error) {
	c.mu.RLock()
	validCache := !c.fetchedAt.IsZero() && now.Sub(c.fetchedAt) < c.ttl
	if validCache {
		if pk, ok := c.keys[kid]; ok {
			c.mu.RUnlock()
			return pk, nil
		}
	}
	c.mu.RUnlock()

	if err := c.refresh(ctx, now); err != nil {
		return nil, err
	}

	c.mu.RLock()
	defer c.mu.RUnlock()
	pk, ok := c.keys[kid]
	if !ok {
		return nil, errJWKSKeyNotFound
	}
	return pk, nil
}

func (c *GoogleJWKSCache) refresh(ctx context.Context, now time.Time) error {
	c.mu.Lock()
	defer c.mu.Unlock()

	// Double-check in case another goroutine refreshed right before us
	if !c.fetchedAt.IsZero() && now.Sub(c.fetchedAt) < 10*time.Second && len(c.keys) > 0 {
		return nil
	}

	reqCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, c.jwksURL, nil)
	if err != nil {
		return fmt.Errorf("%w: %v", errJWKSFetchFailed, err)
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("%w: %v", errJWKSFetchFailed, err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("%w: HTTP %d", errJWKSFetchFailed, resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return fmt.Errorf("%w: %v", errJWKSFetchFailed, err)
	}
	parsed, err := ParseJWKSRSAKeys(body)
	if err != nil {
		return fmt.Errorf("%w: %v", errJWKSFetchFailed, err)
	}
	c.keys = parsed
	c.fetchedAt = now
	return nil
}

// VerifyIDToken validates a Google OIDC RS256 JWT locally using cached RSA public keys.
// Checks RS256 cryptographic signature, iss, aud (when expectedAud != ""), exp, and email_verified.
func (c *GoogleJWKSCache) VerifyIDToken(ctx context.Context, rawJWT, expectedAud string, now time.Time) (email string, name string, err error) {
	parts := strings.Split(strings.TrimSpace(rawJWT), ".")
	if len(parts) != 3 {
		return "", "", errNotJWTFormat
	}

	hdrBytes, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return "", "", fmt.Errorf("%w: header base64 inválido", errJWTInvalidToken)
	}
	var hdr jwtHeader
	if err := json.Unmarshal(hdrBytes, &hdr); err != nil {
		return "", "", fmt.Errorf("%w: header JSON inválido", errJWTInvalidToken)
	}
	if hdr.Alg != "RS256" {
		return "", "", fmt.Errorf("%w: algoritmo '%s' não suportado (esperado RS256)", errJWTInvalidToken, hdr.Alg)
	}
	if strings.TrimSpace(hdr.Kid) == "" {
		return "", "", fmt.Errorf("%w: header sem kid", errJWTInvalidToken)
	}

	pubKey, err := c.getKey(ctx, hdr.Kid, now)
	if err != nil {
		return "", "", err
	}

	sigBytes, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		return "", "", fmt.Errorf("%w: assinatura base64 inválida", errJWTInvalidToken)
	}
	signingInput := parts[0] + "." + parts[1]
	digest := sha256.Sum256([]byte(signingInput))
	if err := rsa.VerifyPKCS1v15(pubKey, crypto.SHA256, digest[:], sigBytes); err != nil {
		return "", "", fmt.Errorf("%w: assinatura RS256 inválida", errJWTInvalidToken)
	}

	payloadBytes, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return "", "", fmt.Errorf("%w: payload base64 inválido", errJWTInvalidToken)
	}
	var claims googleIDTokenClaims
	if err := json.Unmarshal(payloadBytes, &claims); err != nil {
		return "", "", fmt.Errorf("%w: claims JSON inválidos", errJWTInvalidToken)
	}

	if claims.Iss != "https://accounts.google.com" && claims.Iss != "accounts.google.com" {
		return "", "", fmt.Errorf("%w: issuer (iss) inválido (%s)", errJWTInvalidToken, claims.Iss)
	}
	if claims.Exp <= 0 || now.Unix() >= claims.Exp {
		return "", "", fmt.Errorf("%w: token expirado (exp)", errJWTInvalidToken)
	}
	if strings.TrimSpace(expectedAud) != "" && strings.TrimSpace(claims.Aud) != strings.TrimSpace(expectedAud) {
		return "", "", fmt.Errorf("%w: Client ID (aud) do token Google não corresponde a esta aplicação", errJWTInvalidToken)
	}

	email = models.NormalizeEmail(claims.Email)
	if email == "" || !strings.Contains(email, "@") {
		return "", "", fmt.Errorf("%w: token Google sem e-mail válido", errJWTInvalidToken)
	}

	verified := false
	switch v := claims.EmailVerified.(type) {
	case bool:
		verified = v
	case string:
		verified = strings.EqualFold(strings.TrimSpace(v), "true")
	}
	if !verified {
		return "", "", fmt.Errorf("%w: e-mail Google não verificado", errJWTInvalidToken)
	}

	return email, strings.TrimSpace(claims.Name), nil
}
