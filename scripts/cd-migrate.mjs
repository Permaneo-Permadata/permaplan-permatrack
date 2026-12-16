#!/usr/bin/env node

/**
 * cd-migrate.mjs - Runner Padronizado de Migrations para CI/CD do PermaHub
 * Node.js 24 ESM - Zero dependências no package.json da aplicação.
 * Importa 'pg' dinamicamente quando conecta ao banco ou aceita injeção de cliente.
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";

// 1. Configuração padrão e presets
export const DEFAULT_CONFIG = {
  moduleName: "permahub-permaplan",
  migrationsDir: "migrations",
  filePattern: /^(\d{3})_.+\.sql$/,
  forbiddenRootDir: "supabase/migrations",
  lockKey: "permahub_cd.migracoes",
  lockTimeout: "10s",
  statementTimeout: "120s",
};

export const PRESET_CONFIGS = {
  permaplan: {
    moduleName: "permahub-permaplan",
    migrationsDir: "migrations",
    filePattern: /^(\d{3})_.+\.sql$/,
    forbiddenRootDir: "supabase/migrations",
    lockKey: "permahub_cd.migracoes",
    lockTimeout: "10s",
    statementTimeout: "120s",
  },
  portal: {
    moduleName: "permahub-portal",
    migrationsDir: "migrations",
    filePattern: /^(\d{3})-[a-z0-9-]+\.up\.sql$/,
    forbiddenRootDir: "supabase/migrations",
    lockKey: "permahub_cd.migracoes",
    lockTimeout: "10s",
    statementTimeout: "120s",
  },
  compras: {
    moduleName: "permahub-compras",
    migrationsDir: "migrations",
    filePattern: /^(\d{3}[a-z]?)-.+\.sql$/,
    forbiddenRootDir: "supabase/migrations",
    lockKey: "permahub_cd.migracoes",
    lockTimeout: "10s",
    statementTimeout: "120s",
  },
  facilities: {
    moduleName: "permahub-facilities",
    migrationsDir: "supabase/sql",
    filePattern: /^(\d{3})_.+\.sql$/,
    forbiddenRootDir: "supabase/migrations",
    lockKey: "permahub_cd.migracoes",
    lockTimeout: "10s",
    statementTimeout: "120s",
  },
  metrics: {
    moduleName: "permahub-metrics",
    migrationsDir: "supabase/sql",
    filePattern: /^(\d{3})_.+\.sql$/,
    forbiddenRootDir: "supabase/migrations",
    lockKey: "permahub_cd.migracoes",
    lockTimeout: "10s",
    statementTimeout: "120s",
  },
  permarh: {
    moduleName: "permahub-permarh",
    migrationsDir: "migrations",
    filePattern: /^(\d{3})-[a-z0-9-]+\.up\.sql$/,
    forbiddenRootDir: "supabase/migrations",
    lockKey: "permahub_cd.migracoes",
    lockTimeout: "10s",
    statementTimeout: "120s",
  },
};

export function resolveConfig(overrides = {}) {
  let base = { ...DEFAULT_CONFIG };
  const presetKey = overrides.preset || process.env.CD_MIGRATE_PRESET;
  if (presetKey && PRESET_CONFIGS[presetKey]) {
    base = { ...base, ...PRESET_CONFIGS[presetKey] };
  }
  return {
    ...base,
    ...overrides,
  };
}

// 2. Ordenação determinística de arquivos
export function parseMigrationFile(filename, pattern = DEFAULT_CONFIG.filePattern) {
  const match = filename.match(pattern);
  if (!match) return null;
  const rawGroup1 = match[1];
  const numPart = parseInt(rawGroup1, 10);
  return {
    filename,
    orderGroup: rawGroup1,
    numPart: isNaN(numPart) ? 0 : numPart,
  };
}

export function sortMigrationFiles(filenames, pattern = DEFAULT_CONFIG.filePattern) {
  return [...filenames].sort((a, b) => {
    const pA = parseMigrationFile(a, pattern);
    const pB = parseMigrationFile(b, pattern);
    if (!pA && !pB) return a.localeCompare(b);
    if (!pA) return 1;
    if (!pB) return -1;
    if (pA.numPart !== pB.numPart) {
      return pA.numPart - pB.numPart;
    }
    return a.localeCompare(b);
  });
}

// 3. Hash SHA-256 canônico
export function computeCanonicalSha256(content) {
  const normalized = content.replace(/\r\n/g, "\n");
  return crypto.createHash("sha256").update(normalized, "utf8").digest("hex");
}

export function computeRawSha256(content) {
  return crypto.createHash("sha256").update(content, "utf8").digest("hex");
}

export function computeCrlfSha256(content) {
  const crlfNormalized = content.replace(/\r\n/g, "\n").replace(/\n/g, "\r\n");
  return crypto.createHash("sha256").update(crlfNormalized, "utf8").digest("hex");
}

export function matchesAnySha256(fileContent, dbHash) {
  if (!dbHash) return false;
  const canonical = computeCanonicalSha256(fileContent);
  if (canonical === dbHash) return true;
  const raw = computeRawSha256(fileContent);
  if (raw === dbHash) return true;
  const crlf = computeCrlfSha256(fileContent);
  if (crlf === dbHash) return true;
  return false;
}

// 4. Detecção de controle manual de transação
export function hasNoTransactionDirective(content) {
  const lines = content.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (
      line === "-- cd:no-transaction" ||
      line.startsWith("-- cd:no-transaction") ||
      line.startsWith("--cd:no-transaction")
    ) {
      return true;
    }
    // Para no primeiro código SQL executável
    if (!line.startsWith("--") && !line.startsWith("/*") && !line.startsWith("*")) {
      break;
    }
  }
  return false;
}

export function stripCommentsAndStrings(sql) {
  let result = "";
  let i = 0;
  const len = sql.length;

  while (i < len) {
    // 1. Line comment: --
    if (sql[i] === "-" && sql[i + 1] === "-") {
      i += 2;
      while (i < len && sql[i] !== "\n" && sql[i] !== "\r") {
        i++;
      }
      result += " ";
      continue;
    }

    // 2. Block comment: /* ... */
    if (sql[i] === "/" && sql[i + 1] === "*") {
      i += 2;
      while (i < len && !(sql[i] === "*" && sql[i + 1] === "/")) {
        i++;
      }
      if (i < len) {
        i += 2;
      }
      result += " ";
      continue;
    }

    // 3. String literal: '...'
    if (sql[i] === "'") {
      i++;
      while (i < len) {
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            i += 2;
          } else {
            i++;
            break;
          }
        } else {
          i++;
        }
      }
      result += " ";
      continue;
    }

    // 4. Dollar-quoted string: $[a-zA-Z0-9_]*$
    if (sql[i] === "$") {
      const match = sql.slice(i).match(/^\$([a-zA-Z0-9_]*)\$/);
      if (match) {
        const tag = match[0];
        i += tag.length;
        const closingIndex = sql.indexOf(tag, i);
        if (closingIndex !== -1) {
          i = closingIndex + tag.length;
        } else {
          i = len;
        }
        result += " ";
        continue;
      }
    }

    result += sql[i];
    i++;
  }

  return result;
}

export function hasExecutableSql(segment) {
  let i = 0;
  const len = segment.length;
  while (i < len) {
    // 1. Line comment: --
    if (segment[i] === "-" && segment[i + 1] === "-") {
      i += 2;
      while (i < len && segment[i] !== "\n" && segment[i] !== "\r") {
        i++;
      }
      continue;
    }
    // 2. Block comment: /* ... */
    if (segment[i] === "/" && segment[i + 1] === "*") {
      i += 2;
      while (i < len && !(segment[i] === "*" && segment[i + 1] === "/")) {
        i++;
      }
      if (i < len) {
        i += 2;
      }
      continue;
    }
    // 3. Whitespace
    if (/\s/.test(segment[i])) {
      i++;
      continue;
    }
    // Qualquer outro caractere é SQL executável
    return true;
  }
  return false;
}

export function analyzeTransactionControl(sql) {
  const occurrences = [];
  let i = 0;
  const len = sql.length;

  while (i < len) {
    // 1. Line comment: --
    if (sql[i] === "-" && sql[i + 1] === "-") {
      i += 2;
      while (i < len && sql[i] !== "\n" && sql[i] !== "\r") {
        i++;
      }
      continue;
    }

    // 2. Block comment: /* ... */
    if (sql[i] === "/" && sql[i + 1] === "*") {
      i += 2;
      while (i < len && !(sql[i] === "*" && sql[i + 1] === "/")) {
        i++;
      }
      if (i < len) {
        i += 2;
      }
      continue;
    }

    // 3. String literal: '...'
    if (sql[i] === "'") {
      i++;
      while (i < len) {
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            i += 2;
          } else {
            i++;
            break;
          }
        } else {
          i++;
        }
      }
      continue;
    }

    // 4. Dollar-quoted string: $[a-zA-Z0-9_]*$
    if (sql[i] === "$") {
      const match = sql.slice(i).match(/^\$([a-zA-Z0-9_]*)\$/);
      if (match) {
        const tag = match[0];
        i += tag.length;
        const closingIndex = sql.indexOf(tag, i);
        if (closingIndex !== -1) {
          i = closingIndex + tag.length;
        } else {
          i = len;
        }
        continue;
      }
    }

    // 5. Whitespace
    if (/\s/.test(sql[i])) {
      i++;
      continue;
    }

    // 6. Palavra-chave de controle de transação top-level
    const isAtWordBoundary = i === 0 || /\W/.test(sql[i - 1]);
    if (isAtWordBoundary) {
      const remaining = sql.slice(i);
      const match = remaining.match(
        /^(BEGIN(?:\s+TRANSACTION|\s+WORK)?|START\s+TRANSACTION|COMMIT(?:\s+TRANSACTION|\s+WORK)?|ROLLBACK(?:\s+TRANSACTION|\s+WORK)?)\b/i
      );
      if (match) {
        const rawKeyword = match[0];
        const start = i;
        const end = i + rawKeyword.length;

        // Procura ';' opcional imediatamente após (ignorando espaços)
        let semiIndex = end;
        while (semiIndex < len && /\s/.test(sql[semiIndex])) {
          semiIndex++;
        }
        let hasSemicolon = false;
        let tokenEnd = end;
        if (semiIndex < len && sql[semiIndex] === ";") {
          hasSemicolon = true;
          tokenEnd = semiIndex + 1;
        }

        occurrences.push({
          keyword: rawKeyword,
          start,
          end,
          hasSemicolon,
          tokenEnd,
        });

        i = tokenEnd;
        continue;
      }
    }

    i++;
  }

  // 0 ocorrências: nenhum controle de transação
  if (occurrences.length === 0) {
    return {
      kind: "none",
      executableSql: sql,
    };
  }

  const isBegin = (kw) => /^(BEGIN(\s+TRANSACTION|\s+WORK)?|START\s+TRANSACTION)$/i.test(kw.trim());
  const isCommit = (kw) => /^COMMIT(\s+TRANSACTION|\s+WORK)?$/i.test(kw.trim());
  const isRollback = (kw) => /^ROLLBACK(\s+TRANSACTION|\s+WORK)?$/i.test(kw.trim());

  // Se houver algum ROLLBACK
  const hasRollback = occurrences.some((occ) => isRollback(occ.keyword));
  if (hasRollback) {
    return {
      kind: "invalid",
      keyword: "ROLLBACK",
      reason: "Instrução ROLLBACK detectada em migration.",
    };
  }

  // Exatamente 2 ocorrências: 1a é BEGIN/START TRANSACTION e 2a é COMMIT
  if (occurrences.length === 2 && isBegin(occurrences[0].keyword) && isCommit(occurrences[1].keyword)) {
    const occ1 = occurrences[0];
    const occ2 = occurrences[1];

    const hasCodeBefore = hasExecutableSql(sql.slice(0, occ1.start));
    if (hasCodeBefore) {
      return {
        kind: "invalid",
        keyword: occ1.keyword.toUpperCase(),
        reason: "Comando SQL executável detectado antes de BEGIN/START TRANSACTION.",
      };
    }

    const hasCodeAfter = hasExecutableSql(sql.slice(occ2.tokenEnd));
    if (hasCodeAfter) {
      return {
        kind: "invalid",
        keyword: occ2.keyword.toUpperCase(),
        reason: "Comando SQL executável detectado após COMMIT.",
      };
    }

    // Removendo apenas o trecho da 1a ocorrência e da 2a ocorrência
    const executableSql =
      sql.slice(0, occ1.start) +
      sql.slice(occ1.tokenEnd, occ2.start) +
      sql.slice(occ2.tokenEnd);

    return {
      kind: "outer-wrapper",
      executableSql,
    };
  }

  // Qualquer outro caso
  const firstKw = occurrences[0].keyword.toUpperCase();
  let reason = `Instruções manuais de transação detectadas (${occurrences.length} ocorrências).`;
  if (occurrences.length === 1 && isBegin(occurrences[0].keyword)) {
    reason = "Instrução BEGIN sem o correspondente COMMIT de fechamento.";
  } else if (occurrences.length === 1 && isCommit(occurrences[0].keyword)) {
    reason = "Instrução COMMIT avulsa sem BEGIN correspondente.";
  } else if (occurrences.length > 2) {
    reason = `Múltiplos blocos de transação detectados (${occurrences.length} ocorrências). Apenas 1 par BEGIN...COMMIT como envelope externo é permitido.`;
  } else if (occurrences.length === 2 && (!isBegin(occurrences[0].keyword) || !isCommit(occurrences[1].keyword))) {
    reason = `Sequência inválida de controle de transação: '${occurrences[0].keyword}' seguido de '${occurrences[1].keyword}'.`;
  }

  return {
    kind: "invalid",
    keyword: firstKw,
    reason,
  };
}

export function detectManualTransactionControl(sql) {
  const analysis = analyzeTransactionControl(sql);
  if (analysis.kind === "invalid") {
    return analysis.keyword || "TRANSACTION";
  }
  return null;
}

// 5. Schema DDL
export const SCHEMA_DDL_STATEMENTS = [
  "CREATE SCHEMA IF NOT EXISTS permahub_cd",
  "REVOKE ALL ON SCHEMA permahub_cd FROM PUBLIC",
  `CREATE TABLE IF NOT EXISTS permahub_cd.migracoes_aplicadas (
  arquivo     TEXT PRIMARY KEY,
  ordem       TEXT NOT NULL,
  hash_sha256 TEXT NOT NULL,
  origem      TEXT NOT NULL,
  commit_sha  TEXT,
  aplicada_em TIMESTAMPTZ NOT NULL DEFAULT now()
)`,
  "REVOKE ALL ON permahub_cd.migracoes_aplicadas FROM PUBLIC",
];

export const SCHEMA_DDL = SCHEMA_DDL_STATEMENTS.join(";\n") + ";\n";

export async function ensureSchemaAndTable(client) {
  for (const stmt of SCHEMA_DDL_STATEMENTS) {
    await client.query(stmt);
  }
}

// Sanitização de erros
export function redactSensitiveSqlInfo(str) {
  if (!str) return "";
  return String(str)
    .replace(/postgres(?:ql)?:\/\/[^\s]+/gi, "[REDACTED_URL]")
    .replace(/Key\s*\([^)]*\)\s*=\s*\([^)]*\)/gi, "Key (...) = [REDACTED]")
    .replace(/Key\s*\([^)]*\)\s*=\s*[^\s,.]+/gi, "Key (...) = [REDACTED]");
}

export function formatSqlError(err, filename) {
  const parts = [`Erro na execução da migration '${filename}':`];
  if (err.code) parts.push(`  SQLSTATE: ${err.code}`);
  if (err.position) parts.push(`  Position: ${err.position}`);
  if (err.detail) {
    const sanitizedDetail = redactSensitiveSqlInfo(err.detail);
    parts.push(`  Detail: ${sanitizedDetail}`);
  }
  if (err.message) {
    const sanitizedMsg = redactSensitiveSqlInfo(err.message);
    parts.push(`  Message: ${sanitizedMsg}`);
  }
  return parts.join("\n");
}

// Carregador dinâmico do módulo pg compatível com NODE_PATH em ESM
export async function loadPgModule() {
  // 1. Tenta require direto a partir do arquivo atual
  try {
    const req = createRequire(import.meta.url);
    return req("pg");
  } catch {}

  // 2. Se falhar e NODE_PATH estiver definido, tenta a partir de cada diretório
  if (process.env.NODE_PATH) {
    const dirs = process.env.NODE_PATH.split(path.delimiter).map((d) => d.trim()).filter(Boolean);
    const req = createRequire(import.meta.url);
    for (const dir of dirs) {
      try {
        return req(path.join(dir, "pg"));
      } catch {}
      try {
        return req(dir);
      } catch {}
      try {
        return req(path.join(dir, "node_modules", "pg"));
      } catch {}
      try {
        const dummyFile = path.resolve(dir, "dummy_resolver.js");
        const dirReq = createRequire(dummyFile);
        return dirReq("pg");
      } catch {}
    }
  }

  // 3. Fallback import dinâmico ESM
  return await import("pg");
}

// Resolução de SSL / Conexão
export function resolveSslConfig(options = {}) {
  if (options.ssl !== undefined) {
    return options.ssl;
  }
  if (process.env.CD_ALLOW_INSECURE_LOCAL_DB === "1") {
    return false;
  }
  if (process.env.SUPABASE_CA_CERT) {
    return {
      rejectUnauthorized: true,
      ca: process.env.SUPABASE_CA_CERT,
    };
  }
  return {
    rejectUnauthorized: true,
  };
}

export function cleanDatabaseUrl(connectionString, sslConfig) {
  if (!connectionString) return connectionString;
  if (process.env.SUPABASE_CA_CERT || (sslConfig && typeof sslConfig === "object" && sslConfig.ca)) {
    try {
      const u = new URL(connectionString);
      if (u.searchParams.has("sslmode")) {
        u.searchParams.delete("sslmode");
        return u.toString();
      }
    } catch {}
  }
  return connectionString;
}

export async function createDbClient(connectionString = process.env.DATABASE_URL, options = {}) {
  if (!connectionString) {
    throw new Error("DATABASE_URL não configurada no ambiente.");
  }
  let pg;
  try {
    pg = await loadPgModule();
  } catch (err) {
    throw new Error(
      "Módulo 'pg' não encontrado. O módulo deve ser instalado ou fornecido pelo ambiente CI/CD: " + err.message
    );
  }
  const Client = pg.default?.Client || pg.Client;
  const sslConfig = resolveSslConfig(options);
  const cleanUrl = cleanDatabaseUrl(connectionString, sslConfig);

  const client = new Client({
    connectionString: cleanUrl,
    ssl: sslConfig,
  });
  await client.connect();
  return client;
}

// Utilitários de arquivo
export function listLocalMigrations(baseDir, config) {
  const dirPath = path.resolve(baseDir, config.migrationsDir);
  if (!fs.existsSync(dirPath)) {
    return [];
  }
  const files = fs.readdirSync(dirPath);
  const matching = files.filter((f) => config.filePattern.test(f));
  return sortMigrationFiles(matching, config.filePattern);
}

// 6. Subcomandos

// VERIFY (Offline)
export function runVerify(options = {}) {
  const baseDir = path.resolve(options.baseDir || process.cwd());
  const config = resolveConfig(options.config);

  // 1. Falha se existir forbiddenRootDir
  if (config.forbiddenRootDir) {
    const forbiddenPath = path.resolve(baseDir, config.forbiddenRootDir);
    if (fs.existsSync(forbiddenPath)) {
      throw new Error(
        `Diretório proibido detectado: '${config.forbiddenRootDir}'. Migrações do PermaHub devem residir exclusivamente em '${config.migrationsDir}/'.`
      );
    }
  }

  // 2. Lista migrations
  const migrations = listLocalMigrations(baseDir, config);
  if (migrations.length === 0) {
    throw new Error(
      `Nenhuma migration encontrada em '${config.migrationsDir}' correspondendo ao padrão ${config.filePattern}.`
    );
  }

  // 3. Se passado --only-files, valida controle manual de transação apenas para esses arquivos
  if (options.onlyFiles) {
    const requested = Array.isArray(options.onlyFiles)
      ? options.onlyFiles
      : options.onlyFiles.split(",").map((s) => s.trim()).filter(Boolean);

    for (const item of requested) {
      const filename = path.basename(item);
      const filePath = path.resolve(baseDir, config.migrationsDir, filename);
      if (fs.existsSync(filePath)) {
        const content = fs.readFileSync(filePath, "utf8");
        const hasNoTx = hasNoTransactionDirective(content);
        if (!hasNoTx) {
          const analysis = analyzeTransactionControl(content);
          if (analysis.kind === "invalid") {
            throw new Error(
              `Arquivo de migration '${filename}' contém instrução '${analysis.keyword || "TRANSACTION"}' de controle manual de transação sem a diretiva '-- cd:no-transaction' (${analysis.reason}).`
            );
          }
        }
      }
    }
  }

  const result = {
    status: "OK",
    module: config.moduleName,
    migrationsDir: config.migrationsDir,
    totalFiles: migrations.length,
    files: migrations,
  };

  return result;
}

// BOOTSTRAP-BASELINE
export async function runBootstrap(options = {}) {
  const baseDir = path.resolve(options.baseDir || process.cwd());
  const config = resolveConfig(options.config);
  const client = options.client || (await createDbClient(options.connectionString));
  const commitSha = options.commitSha || process.env.GITHUB_SHA || null;

  const localFiles = listLocalMigrations(baseDir, config);
  if (localFiles.length === 0) {
    throw new Error(`Nenhuma migration encontrada em '${config.migrationsDir}' para inicialização de baseline.`);
  }

  let success = false;
  try {
    await client.query("BEGIN");
    // Adquire advisory xact lock
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [config.lockKey]);

    // Cria schema e tabela
    await ensureSchemaAndTable(client);

    let insertedCount = 0;
    for (const file of localFiles) {
      const parsed = parseMigrationFile(file, config.filePattern);
      const filePath = path.resolve(baseDir, config.migrationsDir, file);
      const content = fs.readFileSync(filePath, "utf8");
      const canonicalHash = computeCanonicalSha256(content);

      // Verifica se já existe registro com hash conflitante
      const checkRes = await client.query(
        "SELECT hash_sha256 FROM permahub_cd.migracoes_aplicadas WHERE arquivo = $1",
        [file]
      );

      if (checkRes.rows && checkRes.rows.length > 0) {
        const existingHash = checkRes.rows[0].hash_sha256;
        if (!matchesAnySha256(content, existingHash)) {
          throw new Error(
            `Conflito de baseline na migration '${file}': banco possui hash '${existingHash}' divergente do arquivo local ('${canonicalHash}').`
          );
        }
      } else {
        await client.query(
          `INSERT INTO permahub_cd.migracoes_aplicadas (arquivo, ordem, hash_sha256, origem, commit_sha)
           VALUES ($1, $2, $3, 'baseline:manual', $4)
           ON CONFLICT (arquivo) DO NOTHING`,
          [file, parsed ? parsed.orderGroup : "000", canonicalHash, commitSha]
        );
        insertedCount++;
      }
    }

    await client.query("COMMIT");
    success = true;

    return {
      status: "OK",
      module: config.moduleName,
      totalMigrations: localFiles.length,
      insertedBaseline: insertedCount,
      files: localFiles,
    };
  } catch (err) {
    if (!success) {
      try {
        await client.query("ROLLBACK");
      } catch {}
    }
    throw err;
  } finally {
    if (!options.client) {
      await client.end();
    }
  }
}

// STATUS
export async function runStatus(options = {}) {
  const baseDir = path.resolve(options.baseDir || process.cwd());
  const config = resolveConfig(options.config);
  const client = options.client || (await createDbClient(options.connectionString));

  try {
    // 1. Verifica se tabela existe
    const tblCheck = await client.query("SELECT to_regclass('permahub_cd.migracoes_aplicadas') AS tbl");
    const tableExists = Boolean(tblCheck.rows && tblCheck.rows[0] && tblCheck.rows[0].tbl);

    const localFiles = listLocalMigrations(baseDir, config);

    if (!tableExists) {
      const pubCheck = await client.query(
        "SELECT count(*)::int AS cnt FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'"
      );
      const publicTablesCount = pubCheck.rows && pubCheck.rows[0] ? parseInt(pubCheck.rows[0].cnt, 10) : 0;

      return {
        tableExists: false,
        publicTablesCount,
        appliedCount: 0,
        applied: [],
        pendingCount: localFiles.length,
        pending: localFiles,
        message:
          publicTablesCount > 0
            ? `Tabela 'permahub_cd.migracoes_aplicadas' não existe, mas existem ${publicTablesCount} tabelas no schema 'public'. Execute 'bootstrap-baseline' antes de 'apply'.`
            : "Tabela de controle não existe e schema 'public' está vazio. Banco inicial novo.",
      };
    }

    // 2. Consulta aplicadas
    const res = await client.query(
      "SELECT arquivo, ordem, hash_sha256, origem, commit_sha, aplicada_em FROM permahub_cd.migracoes_aplicadas ORDER BY ordem ASC, arquivo ASC"
    );
    const appliedRows = res.rows || [];
    const appliedMap = new Map();
    for (const r of appliedRows) {
      appliedMap.set(r.arquivo, r);
    }

    // 3. Valida integridade das já aplicadas contra disco
    for (const applied of appliedRows) {
      const filePath = path.resolve(baseDir, config.migrationsDir, applied.arquivo);
      if (!fs.existsSync(filePath)) {
        throw new Error(
          `VIOLAÇÃO DE INTEGRIDADE: Migration registrada no banco '${applied.arquivo}' não existe mais em '${config.migrationsDir}/'.`
        );
      }
      const content = fs.readFileSync(filePath, "utf8");
      if (!matchesAnySha256(content, applied.hash_sha256)) {
        const localHash = computeCanonicalSha256(content);
        throw new Error(
          `ADULTERAÇÃO DETECTADA (tamper): Migration já aplicada '${applied.arquivo}' foi alterada no disco. Hash banco: ${applied.hash_sha256}, Hash local: ${localHash}.`
        );
      }
    }

    // 4. Identifica pendentes
    const pending = localFiles.filter((f) => !appliedMap.has(f));

    return {
      tableExists: true,
      totalLocal: localFiles.length,
      appliedCount: appliedRows.length,
      applied: appliedRows.map((r) => r.arquivo),
      pendingCount: pending.length,
      pending,
    };
  } finally {
    if (!options.client) {
      await client.end();
    }
  }
}

// APPLY
export async function runApply(options = {}) {
  const baseDir = path.resolve(options.baseDir || process.cwd());
  const config = resolveConfig(options.config);
  const client = options.client || (await createDbClient(options.connectionString));
  const commitSha = options.commitSha || process.env.GITHUB_SHA || null;
  const origin = options.origin || process.env.CD_ORIGIN || "cd:automated";

  let sessionLockAcquired = false;
  try {
    // 1. Adquire lock de sessão (protege inclusive transações isoladas em -- cd:no-transaction)
    await client.query("SELECT pg_advisory_lock(hashtext($1))", [config.lockKey]);
    sessionLockAcquired = true;

    // 2. Fail-closed: se tabela não existe e public tem tabelas, aborta
    const tblCheck = await client.query("SELECT to_regclass('permahub_cd.migracoes_aplicadas') AS tbl");
    const tableExists = Boolean(tblCheck.rows && tblCheck.rows[0] && tblCheck.rows[0].tbl);

    if (!tableExists) {
      const pubCheck = await client.query(
        "SELECT count(*)::int AS cnt FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'"
      );
      const publicTablesCount = pubCheck.rows && pubCheck.rows[0] ? parseInt(pubCheck.rows[0].cnt, 10) : 0;
      if (publicTablesCount > 0) {
        throw new Error(
          `ERRO FATAL (Fail-Closed): A tabela de controle 'permahub_cd.migracoes_aplicadas' não existe, mas existem ${publicTablesCount} tabelas no schema 'public'. Execute 'bootstrap-baseline' primeiro para registrar as migrations existentes antes de rodar 'apply'!`
        );
      }
      // Se banco está vazio, cria schema e tabela
      await ensureSchemaAndTable(client);
    }

    // 3. Valida integridade de 100% das migrations já registradas
    const appliedRes = await client.query(
      "SELECT arquivo, hash_sha256 FROM permahub_cd.migracoes_aplicadas ORDER BY ordem ASC, arquivo ASC"
    );
    const appliedRows = appliedRes.rows || [];
    const appliedMap = new Map();

    for (const applied of appliedRows) {
      appliedMap.set(applied.arquivo, applied.hash_sha256);
      const filePath = path.resolve(baseDir, config.migrationsDir, applied.arquivo);
      if (!fs.existsSync(filePath)) {
        throw new Error(
          `ABORTANDO: Migration registrada no banco '${applied.arquivo}' foi removida do disco local.`
        );
      }
      const content = fs.readFileSync(filePath, "utf8");
      if (!matchesAnySha256(content, applied.hash_sha256)) {
        const localHash = computeCanonicalSha256(content);
        throw new Error(
          `ABORTANDO (tamper): Migration já aplicada '${applied.arquivo}' foi modificada. Hash banco: ${applied.hash_sha256}, Hash local: ${localHash}.`
        );
      }
    }

    // 4. Identifica migrations pendentes
    const localFiles = listLocalMigrations(baseDir, config);
    const pending = localFiles.filter((f) => !appliedMap.has(f));

    if (pending.length === 0) {
      writeGitHubOutputs(0, []);
      return {
        appliedCount: 0,
        appliedFiles: [],
        message: "Nenhuma migration pendente. Banco de dados já está atualizado.",
      };
    }

    // 5. Aplica cada migration pendente em ordem
    const appliedFiles = [];
    const summaryEntries = [];

    for (const file of pending) {
      const filePath = path.resolve(baseDir, config.migrationsDir, file);
      const content = fs.readFileSync(filePath, "utf8");
      const canonicalHash = computeCanonicalSha256(content);
      const parsed = parseMigrationFile(file, config.filePattern);
      const order = parsed ? parsed.orderGroup : "000";
      const isNoTx = hasNoTransactionDirective(content);

      let sqlToExecute = content;

      if (!isNoTx) {
        const analysis = analyzeTransactionControl(content);
        if (analysis.kind === "invalid") {
          throw new Error(
            `Migration pendente '${file}' contém instrução '${analysis.keyword || "TRANSACTION"}' de controle manual de transação (${analysis.reason}). Remova o BEGIN/COMMIT ou inclua '-- cd:no-transaction' na primeira linha para comandos concorrentes.`
          );
        }
        sqlToExecute = analysis.executableSql;
      }

      if (isNoTx) {
        // Execução fora de transação
        try {
          await client.query(`SET lock_timeout = '${config.lockTimeout}'`);
          await client.query(`SET statement_timeout = '${config.statementTimeout}'`);
          await client.query(content);
          await client.query(
            `INSERT INTO permahub_cd.migracoes_aplicadas (arquivo, ordem, hash_sha256, origem, commit_sha)
             VALUES ($1, $2, $3, $4, $5)`,
            [file, order, canonicalHash, origin, commitSha]
          );
          await client.query("RESET lock_timeout");
          await client.query("RESET statement_timeout");
        } catch (err) {
          try {
            await client.query("RESET lock_timeout");
            await client.query("RESET statement_timeout");
          } catch {}
          const formatted = formatSqlError(err, file);
          console.error(formatted);
          throw new Error(formatted);
        }
      } else {
        // Execução em transação atômica
        let txBegun = false;
        try {
          await client.query("BEGIN");
          txBegun = true;
          await client.query(`SET LOCAL lock_timeout = '${config.lockTimeout}'`);
          await client.query(`SET LOCAL statement_timeout = '${config.statementTimeout}'`);
          await client.query(sqlToExecute);
          await client.query(
            `INSERT INTO permahub_cd.migracoes_aplicadas (arquivo, ordem, hash_sha256, origem, commit_sha)
             VALUES ($1, $2, $3, $4, $5)`,
            [file, order, canonicalHash, origin, commitSha]
          );
          await client.query("COMMIT");
          txBegun = false;
        } catch (err) {
          if (txBegun) {
            try {
              await client.query("ROLLBACK");
            } catch {}
          }
          const formatted = formatSqlError(err, file);
          console.error(formatted);
          throw new Error(formatted);
        }
      }

      appliedFiles.push(file);
      summaryEntries.push({ file, order, hash: canonicalHash.slice(0, 12), noTx: isNoTx });
    }

    // 6. Outputs CI/CD
    writeGitHubOutputs(appliedFiles.length, appliedFiles, summaryEntries);

    return {
      appliedCount: appliedFiles.length,
      appliedFiles,
    };
  } finally {
    if (sessionLockAcquired) {
      try {
        await client.query("SELECT pg_advisory_unlock(hashtext($1))", [config.lockKey]);
      } catch {}
    }
    if (!options.client) {
      await client.end();
    }
  }
}

function writeGitHubOutputs(count, files, entries = []) {
  if (process.env.GITHUB_OUTPUT) {
    try {
      const out = `applied_count=${count}\napplied_files=${files.join(",")}\n`;
      fs.appendFileSync(process.env.GITHUB_OUTPUT, out, "utf8");
    } catch {}
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    try {
      if (count > 0) {
        let md = `\n### 🚀 Migrations Aplicadas (${count})\n\n`;
        md += `| Arquivo | Ordem | Hash (SHA256) | No-Tx |\n`;
        md += `| :--- | :--- | :--- | :---: |\n`;
        for (const e of entries) {
          md += `| \`${e.file}\` | ${e.order} | \`${e.hash}...\` | ${e.noTx ? "Sim" : "Não"} |\n`;
        }
        md += `\n`;
        fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md, "utf8");
      } else {
        const md = `\n### Migrations — Nenhuma pendente (banco ja sincronizado)\n\n`;
        fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md, "utf8");
      }
    } catch {}
  }
}

// 7. CLI Entrypoint
export async function cli(args = process.argv.slice(2), testOverrides = {}) {
  const command = args[0];
  if (!command || command === "--help" || command === "-h") {
    console.log(`
Uso: node cd-migrate.mjs <subcomando> [opções]

Subcomandos:
  verify             Validação offline (não exige pg nem DATABASE_URL)
  bootstrap-baseline Registra migrations atuais no banco sem re-executá-las
  status             Compara migrations registradas vs arquivos locais
  apply              Aplica migrations pendentes com advisory locks e timeouts

Opções:
  --preset <nome>        Preset de módulo ('portal', 'compras', 'facilities', 'metrics', 'permarh')
  --migrations-dir <dir> Diretório customizado de migrations
  --only-files <lista>   Arquivos a validar (apenas no verify)
  --base-dir <dir>       Diretório base de execução
`);
    return 0;
  }

  // Parse de argumentos simples
  const options = { ...testOverrides };
  for (let i = 1; i < args.length; i++) {
    if (args[i] === "--preset" && args[i + 1]) {
      options.preset = args[++i];
    } else if (args[i] === "--migrations-dir" && args[i + 1]) {
      options.migrationsDir = args[++i];
    } else if (args[i] === "--only-files" && args[i + 1]) {
      options.onlyFiles = args[++i];
    } else if (args[i] === "--base-dir" && args[i + 1]) {
      options.baseDir = args[++i];
    }
  }

  if (options.preset || options.migrationsDir) {
    options.config = {
      ...(options.config || {}),
      ...(options.preset ? { preset: options.preset } : {}),
      ...(options.migrationsDir ? { migrationsDir: options.migrationsDir } : {}),
    };
  }

  try {
    switch (command) {
      case "verify": {
        const res = runVerify(options);
        console.log(`[VERIFY] OK: ${res.totalFiles} migrations válidas em '${res.migrationsDir}'.`);
        return 0;
      }
      case "bootstrap-baseline": {
        const res = await runBootstrap(options);
        console.log(`[BOOTSTRAP] OK: ${res.insertedBaseline} migrations registradas no baseline.`);
        return 0;
      }
      case "status": {
        const res = await runStatus(options);
        console.log(`[STATUS] Aplicadas: ${res.appliedCount}, Pendentes: ${res.pendingCount}`);
        if (res.pending && res.pending.length > 0) {
          console.log(`Pendentes:\n  ${res.pending.join("\n  ")}`);
        }
        return 0;
      }
      case "apply": {
        const res = await runApply(options);
        console.log(`[APPLY] Concluído com sucesso. Aplicadas: ${res.appliedCount}`);
        return 0;
      }
      default:
        console.error(`Subcomando desconhecido: '${command}'. Use --help para ver as opções.`);
        return 1;
    }
  } catch (err) {
    console.error(`[ERRO]: ${err.message}`);
    return 1;
  }
}

// Executa se invocado diretamente
const isDirectRun =
  process.argv[1] &&
  (import.meta.url === pathToFileURL(process.argv[1]).href ||
    path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")));

if (isDirectRun) {
  cli().then((code) => {
    if (code !== 0) process.exit(code);
  });
}
