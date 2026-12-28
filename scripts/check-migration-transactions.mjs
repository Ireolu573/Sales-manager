import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

const migrationsDir = 'supabase/migrations'
const allowlistedMigration = '20261206070000_sales_transaction_idempotency.sql'

function stripNonExecutableSql(source) {
  let output = ''
  let index = 0
  let blockCommentDepth = 0

  while (index < source.length) {
    const rest = source.slice(index)

    if (blockCommentDepth > 0) {
      if (rest.startsWith('/*')) {
        blockCommentDepth += 1
        output += '  '
        index += 2
      } else if (rest.startsWith('*/')) {
        blockCommentDepth -= 1
        output += '  '
        index += 2
      } else {
        output += source[index] === '\n' ? '\n' : ' '
        index += 1
      }
      continue
    }

    if (rest.startsWith('--')) {
      const newline = source.indexOf('\n', index)
      output += ' '
      index = newline === -1 ? source.length : newline
      continue
    }

    if (rest.startsWith('/*')) {
      blockCommentDepth = 1
      output += '  '
      index += 2
      continue
    }

    if (source[index] === "'" || source[index] === '"') {
      const quote = source[index]
      const escapeString = quote === "'"
        && /[eE]/.test(source[index - 1] ?? '')
        && (index < 2 || !/[A-Za-z0-9_$]/.test(source[index - 2]))
      const start = index
      index += 1
      while (index < source.length) {
        if (escapeString && source[index] === '\\') {
          index += Math.min(2, source.length - index)
        } else if (source[index] === quote && source[index + 1] === quote) {
          index += 2
        } else if (source[index] === quote) {
          index += 1
          break
        } else {
          index += 1
        }
      }
      output += source.slice(start, index).replace(/[^\n]/g, ' ')
      continue
    }

    const dollarQuote = rest.match(/^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/)
    if (dollarQuote) {
      const delimiter = dollarQuote[0]
      const closingIndex = source.indexOf(delimiter, index + delimiter.length)
      if (closingIndex === -1) {
        output += source.slice(index).replace(/[^\n]/g, ' ')
        break
      }
      output += source.slice(index, closingIndex + delimiter.length).replace(/[^\n]/g, ' ')
      index = closingIndex + delimiter.length
      continue
    }

    output += source[index]
    index += 1
  }

  return output
}

function transactionControls(source) {
  const executable = stripNonExecutableSql(source)
  const statements = executable.split(';').map((statement) => statement.trim()).filter(Boolean)
  const transactionStatement = /^(?:BEGIN(?:\s+(?:WORK|TRANSACTION))?|START\s+TRANSACTION|COMMIT(?:\s+(?:WORK|TRANSACTION))?(?:\s+AND\s+(?:NO\s+)?CHAIN)?|END(?:\s+(?:WORK|TRANSACTION))?|ROLLBACK(?:\s+(?:WORK|TRANSACTION))?(?:\s+AND\s+(?:NO\s+)?CHAIN)?)$/i

  return statements.filter((statement) => transactionStatement.test(statement)).map((statement) => statement.replace(/\s+/g, ' ').toUpperCase())
}

function assertRepresentativeExamples() {
  const validExamples = [
    { label: 'transaction words inside an ordinary string', sql: "SELECT 'BEGIN; COMMIT; ROLLBACK;';" },
    { label: 'transaction words inside an escaped string', sql: String.raw`SELECT E'escaped \' BEGIN; COMMIT; ROLLBACK;';` },
    { label: 'transaction words inside a quoted identifier', sql: 'SELECT "BEGIN; COMMIT";' },
    { label: 'line and block comments', sql: '-- BEGIN;\n/* START TRANSACTION; */ SELECT 1;' },
    { label: 'comment-separated executable tokens in a regular query', sql: 'SELECT 1; -- not a transaction\nSELECT 2;' },
    { label: 'transaction words inside an anonymous function body', sql: 'CREATE FUNCTION public.example() RETURNS void LANGUAGE plpgsql AS $$ BEGIN COMMIT; END; $$;' },
    { label: 'transaction words inside a tagged function body', sql: 'CREATE FUNCTION public.example_tagged() RETURNS void LANGUAGE plpgsql AS $fn$ BEGIN ROLLBACK; END; $fn$;' },
  ]
  const invalidExamples = [
    { label: 'BEGIN', sql: 'BEGIN;', expected: 'BEGIN' },
    { label: 'BEGIN WORK after a comment', sql: '/* lead-in */ BEGIN WORK; -- legacy wrapper', expected: 'BEGIN WORK' },
    { label: 'START TRANSACTION with a comment between tokens', sql: 'START /* separated */ TRANSACTION;', expected: 'START TRANSACTION' },
    { label: 'COMMIT', sql: 'COMMIT;', expected: 'COMMIT' },
    { label: 'COMMIT WORK with formatting variation', sql: 'COMMIT\nWORK;', expected: 'COMMIT WORK' },
    { label: 'END', sql: 'END; -- PostgreSQL transaction alias', expected: 'END' },
    { label: 'END WORK', sql: 'END /* comment */ WORK;', expected: 'END WORK' },
    { label: 'ROLLBACK after another statement', sql: 'SELECT 1; /* separator */ ROLLBACK;', expected: 'ROLLBACK' },
  ]

  for (const { label, sql } of validExamples) {
    const controls = transactionControls(sql)
    if (controls.length !== 0) {
      throw new Error(`Transaction lint self-test falsely flagged ${label}; found ${controls.join(', ')}.`)
    }
  }
  for (const { label, sql, expected } of invalidExamples) {
    const controls = transactionControls(sql)
    if (controls.length !== 1 || controls[0] !== expected) {
      throw new Error(`Transaction lint self-test failed to detect ${label}; expected "${expected}", found ${controls.join(', ') || 'none'}.`)
    }
  }
}

assertRepresentativeExamples()

const migrationFiles = (await readdir(migrationsDir))
  .filter((file) => file.endsWith('.sql'))
  .sort()

const violations = []

for (const file of migrationFiles) {
  const source = await readFile(join(migrationsDir, file), 'utf8')
  const controls = transactionControls(source)

  if (controls.length === 0) continue

  if (file === allowlistedMigration) {
    const expected = ['BEGIN', 'COMMIT']
    if (controls.join(',') !== expected.join(',')) {
      violations.push(`${file}: allowlisted historical migration must contain exactly BEGIN; and COMMIT;, found ${controls.join(', ') || 'no transaction controls'}.`)
    }
    continue
  }

  violations.push(`${file}: top-level transaction control is prohibited; found ${controls.join(', ')}. Let the migration runner manage the transaction.`)
}

if (violations.length > 0) {
  console.error('Migration transaction-control lint failed:')
  for (const violation of violations) console.error(`- ${violation}`)
  console.error(`Only ${allowlistedMigration} is allowlisted to own a transaction. Representative valid/invalid SQL examples are checked before migrations are linted.`)
  process.exit(1)
}

console.log(`Migration transaction-control lint passed: ${migrationFiles.length} migration files checked; representative SQL examples passed; allowlisted migration: ${allowlistedMigration}.`)
