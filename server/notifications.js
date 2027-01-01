import crypto from 'node:crypto';

/**
 * In-app + email notification dispatcher.
 * Always persists notifications to SQLite (`notifications` + `notification_outbox`).
 * When RESEND_API_KEY and EMAIL_FROM are configured, also delivers real email via Resend.
 */
export function createNotificationService(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS notification_outbox (
      id TEXT PRIMARY KEY,
      recipient_user_id TEXT,
      recipient_email TEXT NOT NULL DEFAULT '',
      restaurant_id TEXT,
      branch_id TEXT,
      channel TEXT NOT NULL DEFAULT 'in_app',
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      data_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'queued',
      provider_ref TEXT NOT NULL DEFAULT '',
      error_message TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      sent_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_outbox_restaurant ON notification_outbox(restaurant_id, created_at DESC);
  `);

  async function dispatch({
    recipientUserId = null,
    recipientEmail = '',
    restaurantId = null,
    branchId = null,
    category = 'general',
    title,
    body,
    data = {},
    sendEmail = true
  }) {
    const now = Date.now();
    const id = crypto.randomUUID();

    // Persist in-app notification for user accounts
    if (recipientUserId) {
      try {
        db.prepare(`
          INSERT INTO notifications (id, recipient_user_id, restaurant_id, category, title, body, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(crypto.randomUUID(), recipientUserId, restaurantId, category, String(title).slice(0, 140), String(body).slice(0, 500), now);
      } catch {}
    }

    let status = 'stored';
    let providerRef = '';
    let errorMessage = '';
    let sentAt = null;
    const apiKey = process.env.RESEND_API_KEY || '';
    const emailFrom = process.env.EMAIL_FROM || '';

    if (sendEmail && recipientEmail && apiKey && emailFrom) {
      try {
        const res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            from: emailFrom,
            to: [recipientEmail],
            subject: title,
            text: body
          })
        });
        const json = await res.json().catch(() => ({}));
        if (res.ok) {
          status = 'sent';
          providerRef = String(json.id || '');
          sentAt = Date.now();
        } else {
          status = 'failed';
          errorMessage = String(json.message || `HTTP ${res.status}`);
        }
      } catch (err) {
        status = 'failed';
        errorMessage = String(err.message || err);
      }
    } else if (sendEmail && recipientEmail) {
      status = 'queued_no_provider';
    }

    db.prepare(`
      INSERT INTO notification_outbox
        (id, recipient_user_id, recipient_email, restaurant_id, branch_id, channel, category, title, body, data_json, status, provider_ref, error_message, created_at, sent_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, recipientUserId, recipientEmail, restaurantId, branchId,
      sendEmail && recipientEmail ? 'email' : 'in_app',
      category, String(title).slice(0, 140), String(body).slice(0, 500),
      JSON.stringify(data || {}), status, providerRef, errorMessage, now, sentAt
    );

    return { id, status, providerRef, errorMessage };
  }

  function listOutbox({ restaurantId = null, limit = 50 } = {}) {
    const rows = restaurantId
      ? db.prepare('SELECT * FROM notification_outbox WHERE restaurant_id = ? ORDER BY created_at DESC LIMIT ?').all(restaurantId, limit)
      : db.prepare('SELECT * FROM notification_outbox ORDER BY created_at DESC LIMIT ?').all(limit);
    return rows.map(r => ({
      ...r,
      data: (() => { try { return JSON.parse(r.data_json || '{}'); } catch { return {}; } })()
    }));
  }

  function providerStatus() {
    return {
      inApp: true,
      email: Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM),
      emailProvider: process.env.RESEND_API_KEY ? 'resend' : 'none (outbox queue only)',
      sms: false,
      whatsapp: false
    };
  }

  return { dispatch, listOutbox, providerStatus };
}
