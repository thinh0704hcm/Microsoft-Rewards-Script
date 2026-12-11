import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'

/**
 * Persistent per-account balance ledger backing the external rewards report.
 *
 * The tg-bot-go `/rewards` report prefers `docker exec <container> node
 * scripts/rewards-export.js` (this DB) over parsing `docker logs --tail`,
 * because a fixed log tail silently drops older ACCOUNT-END lines as the log
 * grows (accounts vanish from the "Top 10" with no error).
 *
 * Storage: `config/rewards.db` (bind-mounted, survives rebuilds), `balances`
 * table keyed by email. Append-only-ish upserts: a later record without a
 * balance (error/skip) updates status/recency but never wipes a known
 * balance. Safe for concurrent cluster workers (WAL + busy_timeout, one row
 * per account so no read-modify-write races).
 *
 * All entry points are best-effort and never throw — recording must not break
 * an account run.
 */

export type RewardAccountStatus = 'ok' | 'suspended' | 'error' | 'bot_warning'

export const REWARDS_DB_FILENAME = 'rewards.db'

let db: DatabaseSync | null = null

export function getRewardsDbPath(): string {
    return path.join(process.cwd(), 'config', REWARDS_DB_FILENAME)
}

function getDb(): DatabaseSync | null {
    if (db) return db
    try {
        fs.mkdirSync(path.join(process.cwd(), 'config'), { recursive: true })
        const handle = new DatabaseSync(getRewardsDbPath())
        handle.exec('PRAGMA journal_mode = WAL')
        handle.exec('PRAGMA busy_timeout = 5000')
        handle.exec('PRAGMA synchronous = NORMAL')
        handle.exec(`
            CREATE TABLE IF NOT EXISTS balances (
                email        TEXT PRIMARY KEY COLLATE NOCASE,
                balance      INTEGER,
                status       TEXT NOT NULL DEFAULT 'ok',
                last_seen_at TEXT NOT NULL
            )
        `)
        db = handle
        return db
    } catch {
        return null
    }
}

export function recordRewardResult(
    email: string,
    opts: { balance?: number | null; status?: RewardAccountStatus } = {}
): void {
    try {
        const database = getDb()
        if (!database || !email) return
        const seenAt = new Date().toISOString()
        const status: RewardAccountStatus = opts.status ?? 'ok'
        if (opts.balance == null) {
            database
                .prepare(
                    `INSERT INTO balances(email, status, last_seen_at) VALUES (?, ?, ?)
                     ON CONFLICT(email) DO UPDATE SET status = excluded.status, last_seen_at = excluded.last_seen_at`
                )
                .run(email, status, seenAt)
        } else {
            database
                .prepare(
                    `INSERT INTO balances(email, balance, status, last_seen_at) VALUES (?, ?, ?, ?)
                     ON CONFLICT(email) DO UPDATE SET balance = excluded.balance, status = excluded.status, last_seen_at = excluded.last_seen_at`
                )
                .run(email, opts.balance, status, seenAt)
        }
    } catch {
        // Recording must never fail an account run.
        return
    }
}
