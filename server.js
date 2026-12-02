const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const zlib = require('zlib');
const https = require('https');
const http = require('http');
const crypto = require('crypto');

// Load Configuration
// In FiveM FXServer, config.js is executed first in the shared global scope.
// If config.yml exists in the resource directory, its values override config.js.
const BackupConfig = (typeof Config !== 'undefined') ? { ...Config } : (typeof global.Config !== 'undefined' ? { ...global.Config } : { ...require('./config.js') });

(function loadYamlConfig() {
    try {
        let basePath = __dirname;
        try { basePath = GetResourcePath(GetCurrentResourceName()); } catch (e) {}
        const ymlPath = path.join(basePath, 'config.yml');
        if (!fs.existsSync(ymlPath)) return;

        const lines = fs.readFileSync(ymlPath, 'utf8').split(/\r?\n/);
        for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line || line.startsWith('#')) continue;
            const colonIdx = line.indexOf(':');
            if (colonIdx === -1) continue;

            const key = line.slice(0, colonIdx).trim();
            let val = line.slice(colonIdx + 1).trim();
            if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
                val = val.slice(1, -1);
            } else if (val === 'true') {
                val = true;
            } else if (val === 'false') {
                val = false;
            } else if (val !== '' && !isNaN(Number(val))) {
                val = Number(val);
            }
            BackupConfig[key] = val;
        }
    } catch (e) {
        console.warn('^3[rc_dbbackup] [WARN]^0 Failed to parse config.yml, using config.js:', e.message);
    }
})();

/**
 * Resolve sensitive credentials from server.cfg convars first, falling back to config.js
 */
function getWebhookUrl() {
    try {
        const convarUrl = GetConvar('rc_dbbackup_webhook', '').trim();
        if (convarUrl) return convarUrl;
    } catch (e) {}
    return BackupConfig.WebhookURL || '';
}

function getBotToken() {
    try {
        const convarToken = GetConvar('rc_dbbackup_bot_token', '').trim();
        if (convarToken) return convarToken;
    } catch (e) {}
    return BackupConfig.DiscordBotToken || '';
}

/**
 * Redact sensitive credentials (passwords, webhook tokens, bot tokens) from error strings
 */
function sanitizeErrorMessage(msg, dbPassword = '') {
    let safe = String(msg || 'Unknown error');
    if (dbPassword && dbPassword.length > 0) {
        safe = safe.split(dbPassword).join('***');
    }
    const webhookUrl = getWebhookUrl();
    if (webhookUrl && webhookUrl.startsWith('http')) {
        safe = safe.split(webhookUrl).join('https://discord.com/api/webhooks/***');
    }
    const botToken = getBotToken();
    if (botToken && botToken.length > 0) {
        safe = safe.split(botToken).join('***');
    }
    return safe;
}

/**
 * Safely escape MySQL identifiers (table/column names)
 */
function escapeSqlIdentifier(identifier) {
    return '`' + String(identifier).replace(/`/g, '``') + '`';
}

// Global state
let isBackupRunning = false;
let backupTimer = null;

// Helpers: Console Logger
const log = {
    info: (msg) => {
        if (!BackupConfig.SilentConsole) console.log(`^2[rc_dbbackup]^0 ${msg}`);
    },
    completed: () => {
        console.log('^2[rc_dbbackup]^0 Database backup completed.');
    },
    warn: (msg) => {
        if (!BackupConfig.SilentConsole) console.warn(`^3[rc_dbbackup] [WARN]^0 ${msg}`);
    },
    error: (msg) => console.error(`^1[rc_dbbackup] [ERROR]^0 ${msg}`)
};

/**
 * Format bytes into human readable string (KB, MB, GB)
 */
function formatBytes(bytes, decimals = 2) {
    if (!bytes || bytes === 0) return '0 Bytes';
    const k = 1024;
    const dm = decimals < 0 ? 0 : decimals;
    const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i];
}

/**
 * Parse database connection details from server.cfg or fallback to config
 */
function getDatabaseConfig() {
    if (BackupConfig.AutoDetectDatabase) {
        let convarString = '';
        try {
            convarString = GetConvar('mysql_connection_string', '');
        } catch (e) {
            convarString = '';
        }
        if (convarString && convarString.trim().length > 0) {
            const parsed = parseConnectionString(convarString.trim());
            if (parsed && parsed.database) {
                return parsed;
            }
        }
    }
    return BackupConfig.Database;
}

/**
 * Robust Connection String Parser
 * Handles URI format (mysql://user:pass@host:port/db) and Key-Value format (server=...;database=...)
 */
function parseConnectionString(connStr) {
    try {
        // URI format: mysql://user:password@host:port/database?charset=utf8mb4
        if (connStr.startsWith('mysql://') || connStr.startsWith('mariadb://')) {
            const urlObj = new URL(connStr);
            const dbName = urlObj.pathname ? urlObj.pathname.replace(/^\//, '') : '';
            return {
                host: urlObj.hostname || '127.0.0.1',
                port: urlObj.port ? parseInt(urlObj.port, 10) : 3306,
                user: decodeURIComponent(urlObj.username || 'root'),
                password: decodeURIComponent(urlObj.password || ''),
                database: dbName
            };
        }

        // Key-Value format: server=127.0.0.1;database=fivem;userid=root;password=...;port=3306
        const parts = connStr.split(';');
        const kv = {};
        for (const part of parts) {
            const [rawKey, ...rawVal] = part.split('=');
            if (rawKey && rawVal.length > 0) {
                const key = rawKey.trim().toLowerCase();
                const val = rawVal.join('=').trim().replace(/^['\"]|['\"]$/g, '');
                kv[key] = val;
            }
        }

        const host = kv['server'] || kv['host'] || kv['data source'] || '127.0.0.1';
        const port = parseInt(kv['port'] || '3306', 10);
        const user = kv['userid'] || kv['user id'] || kv['user'] || kv['uid'] || 'root';
        const password = kv['password'] || kv['pwd'] || '';
        const database = kv['database'] || kv['initial catalog'] || kv['db'] || '';

        if (database) {
            return { host, port, user, password, database };
        }
    } catch (err) {
        log.warn(`Failed to parse mysql_connection_string: ${err.message}. Falling back to config.js.`);
    }

    return null;
}

/**
 * Ensure the local backup directory exists and return absolute path
 */
function getBackupDirectory() {
    let baseResourcePath = '';
    try {
        baseResourcePath = GetResourcePath(GetCurrentResourceName());
    } catch (e) {
        baseResourcePath = __dirname;
    }
    const dir = path.join(baseResourcePath, (BackupConfig.LocalStorage && BackupConfig.LocalStorage.backupDirectory) || 'backups');
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
    return dir;
}

/**
 * Format Date as YYYY-MM-DD_HH-mm-ss for filenames
 */
function getFormattedTimestamp(date = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    const yyyy = date.getFullYear();
    const mm = pad(date.getMonth() + 1);
    const dd = pad(date.getDate());
    const hh = pad(date.getHours());
    const min = pad(date.getMinutes());
    const ss = pad(date.getSeconds());
    return `${yyyy}-${mm}-${dd}_${hh}-${min}-${ss}`;
}

/**
 * Check if a FiveM database wrapper resource (oxmysql, mysql-async, ghmattimysql) is running
 */
function getAvailableDbResource() {
    try {
        if (typeof GetResourceState === 'function') {
            if (GetResourceState('oxmysql') === 'started') return 'oxmysql';
            if (GetResourceState('mysql-async') === 'started') return 'mysql-async';
            if (GetResourceState('ghmattimysql') === 'started') return 'ghmattimysql';
        }
        if (typeof exports !== 'undefined') {
            if (exports['oxmysql']) return 'oxmysql';
            if (exports['mysql-async']) return 'mysql-async';
            if (exports['ghmattimysql']) return 'ghmattimysql';
        }
    } catch (e) {}
    return null;
}

/**
 * Execute raw SQL query across oxmysql / mysql-async / ghmattimysql
 */
function executeSqlQuery(query, params = []) {
    return new Promise((resolve, reject) => {
        try {
            if (typeof exports !== 'undefined' && exports['oxmysql']) {
                const ox = exports['oxmysql'];
                if (typeof ox.query_async === 'function') {
                    ox.query_async(query, params).then(resolve).catch(reject);
                    return;
                }
                if (typeof ox.query === 'function') {
                    const res = ox.query(query, params, (rows) => {
                        resolve(rows);
                    });
                    if (res && typeof res.then === 'function') {
                        res.then(resolve).catch(reject);
                    }
                    return;
                }
                if (typeof ox.rawExecute === 'function') {
                    ox.rawExecute(query, params, (rows) => {
                        resolve(rows);
                    });
                    return;
                }
            }

            if (typeof exports !== 'undefined' && exports['mysql-async']) {
                exports['mysql-async'].mysql_fetch_all(query, params, (rows) => {
                    resolve(rows);
                });
                return;
            }

            if (typeof exports !== 'undefined' && exports['ghmattimysql']) {
                exports['ghmattimysql'].execute(query, params, (rows) => {
                    resolve(rows);
                });
                return;
            }

            reject(new Error('No active FiveM MySQL resource (oxmysql / mysql-async) found to execute query.'));
        } catch (err) {
            reject(err);
        }
    });
}

/**
 * Escape SQL values safely for standard INSERT statements
 */
function escapeSqlValue(val) {
    if (val === null || val === undefined) {
        return 'NULL';
    }
    if (typeof val === 'boolean') {
        return val ? '1' : '0';
    }
    if (typeof val === 'number') {
        return isNaN(val) ? 'NULL' : String(val);
    }
    if (val instanceof Date) {
        return `'${val.toISOString().slice(0, 19).replace('T', ' ')}'`;
    }
    if (Buffer.isBuffer(val)) {
        return `0x${val.toString('hex')}`;
    }
    if (typeof val === 'object') {
        try {
            val = JSON.stringify(val);
        } catch (e) {
            val = String(val);
        }
    }

    // Escape characters
    const str = String(val)
        .replace(/\\/g, '\\\\')
        .replace(/'/g, "\\'")
        .replace(/\0/g, '\\0')
        .replace(/\n/g, '\\n')
        .replace(/\r/g, '\\r')
        .replace(/\x1a/g, '\\Z');

    return `'${str}'`;
}

/**
 * Pure Internal SQL Exporter (Requires Zero child_process / Zero mysqldump permissions!)
 */
async function executeInternalExport(dbConfig, outputPath, useGzip) {
    const fileWriteStream = fs.createWriteStream(outputPath);
    let outStream = fileWriteStream;

    if (useGzip) {
        const gzip = zlib.createGzip({ level: (BackupConfig.Compression && BackupConfig.Compression.level) || 9 });
        gzip.pipe(fileWriteStream);
        outStream = gzip;
    }

    const writeChunk = (chunk) => {
        return new Promise((resolve) => {
            if (!outStream.write(chunk)) {
                outStream.once('drain', resolve);
            } else {
                resolve();
            }
        });
    };

    // 1. Write Header
    const nowStr = new Date().toISOString().replace('T', ' ').slice(0, 19);
    await writeChunk(`-- ========================================================\n`);
    await writeChunk(`-- FiveM Database Dump (rc_dbbackup)\n`);
    await writeChunk(`-- Generated: ${nowStr}\n`);
    await writeChunk(`-- Database: ${dbConfig.database}\n`);
    await writeChunk(`-- ========================================================\n\n`);
    await writeChunk(`SET FOREIGN_KEY_CHECKS=0;\n`);
    await writeChunk(`SET SQL_MODE="NO_AUTO_VALUE_ON_ZERO";\n`);
    await writeChunk(`SET AUTOCOMMIT=0;\n`);
    await writeChunk(`START TRANSACTION;\n`);
    await writeChunk(`SET time_zone = "+00:00";\n\n`);

    // 2. Fetch all tables
    const tableRows = await executeSqlQuery(`SHOW FULL TABLES WHERE Table_type = 'BASE TABLE'`);
    if (!tableRows || tableRows.length === 0) {
        log.warn(`No tables found in database ${dbConfig.database}.`);
    } else {
        for (const row of tableRows) {
            const tableName = Object.values(row)[0];
            if (!tableName) continue;

            // Get Create Table DDL
            try {
                const createRows = await executeSqlQuery(`SHOW CREATE TABLE ${escapeSqlIdentifier(tableName)}`);
                if (createRows && createRows.length > 0) {
                    const createSql = createRows[0]['Create Table'] || createRows[0]['Create View'] || Object.values(createRows[0])[1];
                    await writeChunk(`--\n-- Table structure for table ${escapeSqlIdentifier(tableName)}\n--\n\n`);
                    await writeChunk(`DROP TABLE IF EXISTS ${escapeSqlIdentifier(tableName)};\n`);
                    await writeChunk(`${createSql};\n\n`);
                }
            } catch (createErr) {
                log.warn(`Could not fetch schema for table ${tableName}: ${createErr.message}`);
                continue;
            }

            // Get Table Data
            try {
                const rows = await executeSqlQuery(`SELECT * FROM ${escapeSqlIdentifier(tableName)}`);
                if (rows && rows.length > 0) {
                    const columns = Object.keys(rows[0]);
                    const escapedCols = columns.map((c) => escapeSqlIdentifier(c)).join(', ');

                    await writeChunk(`--\n-- Dumping data for table ${escapeSqlIdentifier(tableName)} (${rows.length} rows)\n--\n\n`);
                    await writeChunk(`LOCK TABLES ${escapeSqlIdentifier(tableName)} WRITE;\n`);

                    // Write in batches of 200 rows per INSERT statement
                    const batchSize = 200;
                    for (let i = 0; i < rows.length; i += batchSize) {
                        const batch = rows.slice(i, i + batchSize);
                        const valuesList = batch.map((r) => {
                            const rowVals = columns.map((col) => escapeSqlValue(r[col]));
                            return `(${rowVals.join(', ')})`;
                        });

                        await writeChunk(`INSERT INTO \`${tableName}\` (${escapedCols}) VALUES\n${valuesList.join(',\n')};\n`);
                    }

                    await writeChunk(`UNLOCK TABLES;\n\n`);
                }
            } catch (dataErr) {
                log.warn(`Could not dump data for table ${tableName}: ${dataErr.message}`);
            }
        }
    }

    // 3. Write Footer
    await writeChunk(`COMMIT;\n`);
    await writeChunk(`SET FOREIGN_KEY_CHECKS=1;\n`);

    // End stream
    return new Promise((resolve, reject) => {
        outStream.end();
        fileWriteStream.on('finish', resolve);
        fileWriteStream.on('error', reject);
    });
}

/**
 * Dump Database via mysqldump CLI
 */
function executeCliDump(dbConfig, outputPath, useGzip) {
    return new Promise((resolve, reject) => {
        const mysqldumpBin = BackupConfig.MysqldumpPath || 'mysqldump';
        
        const args = [
            `--host=${dbConfig.host}`,
            `--port=${dbConfig.port}`,
            `--user=${dbConfig.user}`,
            '--single-transaction',
            '--quick',
            '--routines',
            '--triggers',
            '--default-character-set=utf8mb4'
        ];

        if (dbConfig.password && dbConfig.password.length > 0) {
            args.push(`--password=${dbConfig.password}`);
        }

        args.push(dbConfig.database);

        let child;
        try {
            child = spawn(mysqldumpBin, args, {
                windowsHide: true,
                stdio: ['ignore', 'pipe', 'pipe']
            });
        } catch (spawnErr) {
            return reject(spawnErr);
        }

        let stderrData = '';
        child.stderr.on('data', (data) => {
            const str = data.toString();
            if (!str.includes('Using a password on the command line interface can be insecure')) {
                stderrData += str;
            }
        });

        const fileWriteStream = fs.createWriteStream(outputPath);

        if (useGzip) {
            const gzip = zlib.createGzip({ level: (BackupConfig.Compression && BackupConfig.Compression.level) || 9 });
            child.stdout.pipe(gzip).pipe(fileWriteStream);
        } else {
            child.stdout.pipe(fileWriteStream);
        }

        let hasError = false;

        child.on('error', (err) => {
            hasError = true;
            if (err.code === 'ENOENT') {
                reject(new Error(`mysqldump executable not found at "${mysqldumpBin}".`));
            } else {
                reject(err);
            }
        });

        child.on('close', (code) => {
            if (hasError) return;
            if (code !== 0 && stderrData && stderrData.toLowerCase().includes('error')) {
                return reject(new Error(`mysqldump exited with code ${code}: ${stderrData.trim()}`));
            }
        });

        fileWriteStream.on('finish', () => {
            if (hasError) return;
            if (stderrData && stderrData.toLowerCase().includes('error')) {
                return reject(new Error(`mysqldump failed: ${stderrData.trim()}`));
            }
            resolve();
        });

        fileWriteStream.on('error', (err) => {
            reject(err);
        });
    });
}

/**
 * Perform Database Dump (Decides between Internal pure JS dump vs mysqldump CLI)
 */
async function executeDump(dbConfig, outputPath, useGzip) {
    const engine = (BackupConfig.Engine || 'auto').toLowerCase();
    const hasDbResource = getAvailableDbResource();

    if (engine === 'oxmysql' || (engine === 'auto' && hasDbResource)) {
        log.info(`Using pure internal database exporter via [^3${hasDbResource || 'oxmysql'}^0] (No child_process needed)...`);
        return await executeInternalExport(dbConfig, outputPath, useGzip);
    }

    log.info(`Using mysqldump CLI binary...`);
    return await executeCliDump(dbConfig, outputPath, useGzip);
}

/**
 * Build and send multipart/form-data Discord Webhook request (Zero npm dependencies)
 * Adds ?wait=true so Discord returns the created Message object containing its ID.
 */
function sendDiscordWebhook(webhookUrl, payloadJson, fileBuffer, fileName) {
    return new Promise((resolve, reject) => {
        if (!webhookUrl || webhookUrl.includes('PASTE_YOUR_DISCORD_WEBHOOK_URL_HERE') || !webhookUrl.startsWith('http')) {
            return reject(new Error('Invalid or unconfigured Discord Webhook URL in config.js.'));
        }

        const boundary = '----FiveMBackupBoundary' + crypto.randomBytes(16).toString('hex');
        const urlObj = new URL(webhookUrl);
        // Instruct Discord to wait and return the created message object with message ID
        urlObj.searchParams.set('wait', 'true');

        const isHttps = urlObj.protocol === 'https:';
        const client = isHttps ? https : http;

        // Build multipart parts
        const crlf = '\r\n';
        let bodyHeader = '';

        // Part 1: payload_json
        bodyHeader += `--${boundary}${crlf}`;
        bodyHeader += `Content-Disposition: form-data; name="payload_json"${crlf}`;
        bodyHeader += `Content-Type: application/json${crlf}${crlf}`;
        bodyHeader += JSON.stringify(payloadJson) + crlf;

        // Part 2: file attachment
        let fileHeader = '';
        if (fileBuffer && fileName) {
            const mimeType = fileName.endsWith('.gz') ? 'application/gzip' : 'application/sql';
            fileHeader += `--${boundary}${crlf}`;
            fileHeader += `Content-Disposition: form-data; name="files[0]"; filename="${fileName}"${crlf}`;
            fileHeader += `Content-Type: ${mimeType}${crlf}${crlf}`;
        }

        const footer = `${crlf}--${boundary}--${crlf}`;

        const headerBuffer = Buffer.from(bodyHeader + fileHeader, 'utf8');
        const footerBuffer = Buffer.from(footer, 'utf8');

        const totalLength = headerBuffer.length + (fileBuffer ? fileBuffer.length : 0) + footerBuffer.length;

        const options = {
            hostname: urlObj.hostname,
            port: urlObj.port || (isHttps ? 443 : 80),
            path: urlObj.pathname + urlObj.search,
            method: 'POST',
            headers: {
                'Content-Type': `multipart/form-data; boundary=${boundary}`,
                'Content-Length': totalLength,
                'User-Agent': 'FiveM-DB-Backup/1.0'
            }
        };

        const req = client.request(options, (res) => {
            let resBody = '';
            res.on('data', (chunk) => { resBody += chunk; });
            res.on('end', () => {
                if (res.statusCode >= 200 && res.statusCode < 300) {
                    let msgObj = null;
                    try {
                        msgObj = JSON.parse(resBody);
                    } catch (e) {}
                    resolve({ statusCode: res.statusCode, body: resBody, message: msgObj });
                } else {
                    reject(new Error(`Discord API returned status ${res.statusCode}: ${resBody}`));
                }
            });
        });

        req.on('error', (err) => {
            reject(err);
        });

        // Write buffers
        req.write(headerBuffer);
        if (fileBuffer) {
            req.write(fileBuffer);
        }
        req.write(footerBuffer);
        req.end();
    });
}

/**
 * Delete a webhook message from Discord using the native Webhook DELETE endpoint
 * (No bot token required!)
 */
function deleteWebhookMessage(webhookUrl, messageId) {
    return new Promise((resolve) => {
        try {
            const urlObj = new URL(webhookUrl);
            const cleanPath = urlObj.pathname.replace(/\/$/, '');
            const deletePath = `${cleanPath}/messages/${messageId}`;
            const isHttps = urlObj.protocol === 'https:';
            const client = isHttps ? https : http;

            const options = {
                hostname: urlObj.hostname,
                port: urlObj.port || (isHttps ? 443 : 80),
                path: deletePath,
                method: 'DELETE',
                headers: {
                    'User-Agent': 'FiveM-DB-Backup/1.0'
                }
            };

            const req = client.request(options, (res) => {
                // 204 = deleted, 404 = already deleted
                resolve(res.statusCode === 204 || res.statusCode === 404);
            });

            req.on('error', () => resolve(false));
            req.end();
        } catch (e) {
            resolve(false);
        }
    });
}

/**
 * Path to store tracked Discord message IDs
 */
function getDiscordHistoryPath() {
    return path.join(getBackupDirectory(), 'discord_messages.json');
}

/**
 * Load tracked Discord message history
 */
function loadDiscordHistory() {
    try {
        const historyFile = getDiscordHistoryPath();
        if (fs.existsSync(historyFile)) {
            return JSON.parse(fs.readFileSync(historyFile, 'utf8'));
        }
    } catch (e) {}
    return [];
}

/**
 * Save tracked Discord message history
 */
function saveDiscordHistory(history) {
    try {
        const historyFile = getDiscordHistoryPath();
        fs.writeFileSync(historyFile, JSON.stringify(history, null, 2), 'utf8');
    } catch (e) {}
}

/**
 * Delete a specific channel message using a Bot Token (Optional fallback)
 */
function deleteChannelMessageViaBot(channelId, messageId, botToken) {
    return new Promise((resolve) => {
        try {
            const options = {
                hostname: 'discord.com',
                port: 443,
                path: `/api/v10/channels/${channelId}/messages/${messageId}`,
                method: 'DELETE',
                headers: {
                    'Authorization': `Bot ${botToken}`,
                    'User-Agent': 'FiveM-DB-Backup/1.0'
                }
            };
            const req = https.request(options, (res) => {
                resolve(res.statusCode === 204 || res.statusCode === 404);
            });
            req.on('error', () => resolve(false));
            req.end();
        } catch (e) {
            resolve(false);
        }
    });
}

/**
 * Scan channel and delete excess messages using Bot Token (if provided in config)
 */
function purgeChannelViaBot(channelId, botToken, maxKeep) {
    return new Promise((resolve) => {
        try {
            const options = {
                hostname: 'discord.com',
                port: 443,
                path: `/api/v10/channels/${channelId}/messages?limit=100`,
                method: 'GET',
                headers: {
                    'Authorization': `Bot ${botToken}`,
                    'User-Agent': 'FiveM-DB-Backup/1.0'
                }
            };

            const req = https.request(options, (res) => {
                let data = '';
                res.on('data', (c) => { data += c; });
                res.on('end', async () => {
                    try {
                        if (res.statusCode === 200) {
                            const messages = JSON.parse(data);
                            const backupMsgs = messages.filter((m) => {
                                const hasSqlAttach = m.attachments && m.attachments.some(a => a.filename && (a.filename.endsWith('.sql.gz') || a.filename.endsWith('.sql')));
                                return hasSqlAttach || m.webhook_id;
                            });

                            if (backupMsgs.length > maxKeep) {
                                const toDelete = backupMsgs.slice(maxKeep);
                                for (const msg of toDelete) {
                                    await deleteChannelMessageViaBot(channelId, msg.id, botToken);
                                    await new Promise((r) => setTimeout(r, 250));
                                }
                            }
                        }
                    } catch (err) {}
                    resolve();
                });
            });

            req.on('error', () => resolve());
            req.end();
        } catch (e) {
            resolve();
        }
    });
}

/**
 * Manage Discord channel backups: enforces MaxDiscordBackups (e.g. max 15)
 * Deletes any older backup messages exceeding the limit from Discord!
 */
async function manageDiscordBackups(newMsgId, channelId) {
    const maxAllowed = BackupConfig.MaxDiscordBackups || 15;
    let history = loadDiscordHistory();

    if (newMsgId) {
        history.push({ id: newMsgId, time: Date.now() });
    }

    // 1. Optional Bot-Token channel purge (cleans up any older pre-existing messages)
    const botToken = getBotToken();
    if (botToken && botToken.length > 0 && channelId) {
        try {
            await purgeChannelViaBot(channelId, botToken, maxAllowed);
        } catch (e) {}
    }

    // 2. Native Webhook message deletion
    if (history.length > maxAllowed) {
        const excessCount = history.length - maxAllowed;
        const toDelete = history.slice(0, excessCount);
        const remaining = history.slice(excessCount);
        const webhookUrl = getWebhookUrl();

        for (const item of toDelete) {
            await deleteWebhookMessage(webhookUrl, item.id);
            // 250ms delay between deletes to avoid hitting Discord rate limits
            await new Promise((r) => setTimeout(r, 250));
        }

        history = remaining;
    }

    saveDiscordHistory(history);
}

/**
 * Send error notification embed to Discord
 */
async function sendDiscordError(errorMessage, dbName) {
    try {
        const payload = {
            username: BackupConfig.WebhookName || 'FiveM Database Backup',
            avatar_url: BackupConfig.WebhookAvatar || undefined,
            embeds: [
                {
                    title: '❌ Database Backup Failed',
                    description: `An error occurred while backing up database **${dbName || 'Unknown'}**:\n\`\`\`${errorMessage.substring(0, 1500)}\`\`\``,
                    color: (BackupConfig.DiscordEmbed && BackupConfig.DiscordEmbed.colorError) || 0xe74c3c,
                    timestamp: new Date().toISOString(),
                    footer: {
                        text: (BackupConfig.DiscordEmbed && BackupConfig.DiscordEmbed.footerText) || 'FiveM Auto Backup System'
                    }
                }
            ]
        };

        await sendDiscordWebhook(getWebhookUrl(), payload, null, null);
    } catch (e) {
        log.error(`Failed to send error embed to Discord: ${e.message}`);
    }
}

/**
 * Clean up older local backup files based on max count and age retention
 */
function cleanupLocalBackups(backupDir) {
    try {
        if (!BackupConfig.LocalStorage || !BackupConfig.LocalStorage.saveLocalCopy) return;

        const files = fs.readdirSync(backupDir)
            .filter((f) => f.startsWith('backup-') && (f.endsWith('.sql') || f.endsWith('.sql.gz')))
            .map((f) => {
                const fullPath = path.join(backupDir, f);
                const stats = fs.statSync(fullPath);
                return {
                    name: f,
                    path: fullPath,
                    mtime: stats.mtimeMs,
                    size: stats.size
                };
            })
            .sort((a, b) => b.mtime - a.mtime); // Newest first

        const now = Date.now();
        const maxKeep = BackupConfig.LocalStorage.maxBackupsToKeep || 15;
        const deleteAfterHours = BackupConfig.LocalStorage.deleteAfterHours || 24;
        const maxAgeMs = deleteAfterHours * 60 * 60 * 1000;

        files.forEach((file, index) => {
            const isExceedingCount = index >= maxKeep;
            const isTooOld = deleteAfterHours > 0 && (now - file.mtime) > maxAgeMs;

            if (isExceedingCount || isTooOld) {
                try {
                    fs.unlinkSync(file.path);
                } catch (delErr) {}
            }
        });
    } catch (err) {}
}

/**
 * Primary Backup Execution Function
 */
async function performBackup(triggerSource = 'Timer') {
    if (isBackupRunning) {
        return { success: false, reason: 'Already in progress' };
    }

    isBackupRunning = true;
    const startTime = Date.now();

    const dbConfig = getDatabaseConfig();
    if (!dbConfig || !dbConfig.database) {
        const errMsg = 'No valid database configuration found! Check server.cfg convar mysql_connection_string or config.js.';
        log.error(errMsg);
        isBackupRunning = false;
        await sendDiscordError(errMsg, 'Unknown');
        return { success: false, reason: errMsg };
    }

    const timestamp = getFormattedTimestamp();
    const useGzip = (BackupConfig.Compression && BackupConfig.Compression.enabled) !== false;
    const extension = useGzip ? 'sql.gz' : 'sql';
    const fileName = `backup-${dbConfig.database}-${timestamp}.${extension}`;
    const backupDir = getBackupDirectory();
    const filePath = path.join(backupDir, fileName);

    try {
        // 1. Run Dump
        await executeDump(dbConfig, filePath, useGzip);

        // Verify file exists and has content
        if (!fs.existsSync(filePath)) {
            throw new Error(`Backup output file was not created at: ${filePath}`);
        }

        const stats = fs.statSync(filePath);
        if (stats.size === 0) {
            throw new Error('Generated backup file is empty (0 bytes). Check database permissions and table status.');
        }

        const durationSec = ((Date.now() - startTime) / 1000).toFixed(2);
        const formattedSize = formatBytes(stats.size);

        // 2. Read file buffer for Discord upload
        const fileBuffer = fs.readFileSync(filePath);

        // 3. Build Discord Payload & Rich Embed
        let serverHostname = 'FiveM Server';
        try {
            serverHostname = GetConvar('sv_hostname', 'FiveM Server');
        } catch (e) {}
        
        const unixTimestamp = Math.floor(Date.now() / 1000);

        const embedFields = [
            {
                name: '🗄️ Database',
                value: `\`${dbConfig.database}\``,
                inline: true
            },
            {
                name: '📦 Backup Size',
                value: `\`${formattedSize}\`${useGzip ? ' *(Gzip compressed)*' : ''}`,
                inline: true
            },
            {
                name: '⏱️ Duration',
                value: `\`${durationSec}s\``,
                inline: true
            },
            {
                name: '🚀 Triggered By',
                value: `\`${triggerSource}\``,
                inline: true
            },
            {
                name: '📅 Date & Time',
                value: `<t:${unixTimestamp}:F> (<t:${unixTimestamp}:R>)`,
                inline: true
            }
        ];

        if (BackupConfig.DiscordEmbed && BackupConfig.DiscordEmbed.includeServerName && serverHostname) {
            embedFields.push({
                name: '🖥️ Server Hostname',
                value: `\`${serverHostname.substring(0, 100)}\``,
                inline: false
            });
        }

        const payload = {
            username: BackupConfig.WebhookName || 'FiveM Database Backup',
            avatar_url: BackupConfig.WebhookAvatar || undefined,
            embeds: [
                {
                    title: (BackupConfig.DiscordEmbed && BackupConfig.DiscordEmbed.title) || '💾 Database Backup Completed',
                    description: `✅ **Backup completed successfully** and attached below.\n📄 **File:** \`${fileName}\``,
                    color: (BackupConfig.DiscordEmbed && BackupConfig.DiscordEmbed.colorSuccess) || 0x2ecc71,
                    thumbnail: BackupConfig.WebhookAvatar ? { url: BackupConfig.WebhookAvatar } : undefined,
                    fields: embedFields,
                    timestamp: new Date().toISOString(),
                    footer: {
                        text: (BackupConfig.DiscordEmbed && BackupConfig.DiscordEmbed.footerText) || 'FiveM Auto Backup System',
                        icon_url: BackupConfig.WebhookAvatar || undefined
                    }
                }
            ]
        };

        // 4. Send to Discord and retrieve message ID
        const uploadResult = await sendDiscordWebhook(getWebhookUrl(), payload, fileBuffer, fileName);

        // 5. Discord Retention Management: Automatically purge older backup messages if exceeding MaxDiscordBackups (15)
        const newMsgId = uploadResult?.message?.id;
        const channelId = uploadResult?.message?.channel_id;
        await manageDiscordBackups(newMsgId, channelId);

        // 6. Local Retention Management
        if (BackupConfig.LocalStorage && BackupConfig.LocalStorage.saveLocalCopy) {
            cleanupLocalBackups(backupDir);
        } else {
            try {
                fs.unlinkSync(filePath);
            } catch (e) {}
        }

        isBackupRunning = false;

        // Clean single-line console output
        log.completed();

        return { success: true, fileName, size: formattedSize, duration: durationSec };
    } catch (error) {
        const safeError = sanitizeErrorMessage(error.message, dbConfig.password);
        log.error(`Backup execution failed: ${safeError}`);
        isBackupRunning = false;

        // Send alert to Discord
        await sendDiscordError(safeError, dbConfig.database);

        return { success: false, reason: safeError };
    }
}

// -------------------------------------------------------------
// In-game / Console Command Registration
// -------------------------------------------------------------
if (BackupConfig.Command && BackupConfig.Command.enabled) {
    const cmdName = BackupConfig.Command.name || 'backupdb';
    const acePerm = BackupConfig.Command.acePermission || 'command.backupdb';

    try {
        RegisterCommand(cmdName, async (source, args, rawCommand) => {
            const isConsole = source === 0;
            let triggerLabel = 'Server Console';
            if (!isConsole) {
                try {
                    triggerLabel = `Player [${source}] ${GetPlayerName(source)}`;
                } catch (e) {
                    triggerLabel = `Player [${source}]`;
                }
            }

            if (!isConsole) {
                let hasAce = false;
                try {
                    hasAce = IsPlayerAceAllowed(source.toString(), acePerm);
                } catch (e) {
                    hasAce = false;
                }
                if (!hasAce) {
                    try {
                        emit('chat:addMessage', {
                            color: [255, 50, 50],
                            args: ['[rc_dbbackup]', 'You do not have permission to execute this command!']
                        });
                    } catch (e) {}
                    return;
                }
            }

            if (!isConsole) {
                try {
                    emit('chat:addMessage', {
                        color: [50, 200, 255],
                        args: ['[rc_dbbackup]', '🔄 Initiating database backup to Discord...']
                    });
                } catch (e) {}
            }

            const result = await performBackup(triggerLabel);

            if (result.success) {
                if (!isConsole) {
                    try {
                        emit('chat:addMessage', {
                            color: [50, 255, 50],
                            args: ['[rc_dbbackup]', `✅ Database backup completed.`]
                        });
                    } catch (e) {}
                }
            } else {
                if (!isConsole) {
                    try {
                        emit('chat:addMessage', {
                            color: [255, 50, 50],
                            args: ['[rc_dbbackup]', `❌ Backup failed: ${result.reason}`]
                        });
                    } catch (e) {}
                }
            }
        }, false);
    } catch (e) {}
}

// -------------------------------------------------------------
// Scheduler Initialization
// -------------------------------------------------------------
function initializeScheduler() {
    const intervalMinutes = Math.max(1, BackupConfig.IntervalMinutes || 10);
    const intervalMs = intervalMinutes * 60 * 1000;

    if (backupTimer) {
        clearInterval(backupTimer);
    }

    backupTimer = setInterval(() => {
        performBackup('Scheduled Timer (10m)');
    }, intervalMs);

    // Initial startup backup if configured
    if (BackupConfig.BackupOnStartup) {
        setTimeout(() => {
            performBackup('Server Startup');
        }, 5000); // 5-second initial delay to allow DB pools to settle
    }
}

// Start Scheduler
initializeScheduler();
