#!/usr/bin/env node
// Read-only export of the persistent per-account balance ledger
// (config/rewards.db, `balances` table, maintained by src/util/RewardsLedger.ts).
// Emits JSON: { accounts: [{ email, status, balance, last_seen_at }] }
// Meant to run in the rewards container: docker exec <name> node scripts/rewards-export.js
// An absent db/table (or any read failure) yields { accounts: [] } / { error }
// so the caller (tg-bot-go) transparently falls back to parsing docker logs.
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

function resolveDb() {
    const candidates = [
        path.resolve(process.cwd(), 'config', 'rewards.db'),
        path.join(__dirname, '..', 'config', 'rewards.db'),
        path.join(__dirname, '..', 'dist', 'config', 'rewards.db'),
        path.join(__dirname, '..', 'src', 'config', 'rewards.db')
    ]
    return candidates.find(p => {
        try {
            return fs.existsSync(p)
        } catch {
            return false
        }
    })
}

const dbPath = resolveDb()
if (!dbPath) {
    console.log(JSON.stringify({ accounts: [] }))
    process.exit(0)
}

let db
try {
    db = new DatabaseSync(dbPath, { readOnly: true })
} catch (err) {
    // Unreadable/locked db — report the error so the caller can fall back
    // instead of crashing.
    console.log(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }))
    process.exit(0)
}

try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'balances'").all()
    if (tables.length === 0) {
        console.log(JSON.stringify({ accounts: [] }))
        process.exit(0)
    }

    // A row whose balance is still NULL (only ever seen in error/skip states)
    // exports as 0 so it never outranks real balances.
    const accounts = db
        .prepare(
            `SELECT email, status, COALESCE(balance, 0) AS balance, last_seen_at
             FROM balances ORDER BY email`
        )
        .all()

    console.log(JSON.stringify({ accounts }))
} catch (err) {
    console.log(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }))
} finally {
    db.close()
}
