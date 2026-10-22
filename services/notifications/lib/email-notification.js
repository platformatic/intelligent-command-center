'use strict'

function buildEmailNotification (notification) {
  const { level, sourceService, title, message } = notification
  const severityStyles = {
    info: { label: 'Info', color: '#2563eb', background: '#eff6ff' },
    warn: { label: 'Warning', color: '#b45309', background: '#fffbeb' },
    critical: { label: 'Critical', color: '#b91c1c', background: '#fef2f2' }
  }
  const { label, color, background } = severityStyles[level]
  const subject = `[${label}] ${title}`
  const text = `${label} · Service: ${sourceService}\n\n${title}\n\n${message}`
  const serviceHtml = escapeHtml(sourceService)
  const titleHtml = escapeHtml(title)
  const messageHtml = escapeHtml(message).replace(/\r\n|\r|\n/g, '<br>')
  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f3f4f6;color:#111827;font-family:Arial,Helvetica,sans-serif;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f3f4f6;">
    <tr><td align="center" style="padding:32px 16px;">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;">
        <tr><td style="padding:0 0 16px;font-size:13px;font-weight:bold;letter-spacing:1px;color:#6b7280;">ICC NOTIFICATIONS</td></tr>
        <tr><td style="background:#ffffff;border:1px solid #e5e7eb;border-top:4px solid ${color};border-radius:8px;padding:28px;">
          <table role="presentation" cellspacing="0" cellpadding="0">
            <tr>
              <td style="padding:5px 10px;border-radius:4px;background:${background};color:${color};font-size:12px;font-weight:bold;">${label}</td>
              <td style="padding-left:12px;font-size:13px;color:#6b7280;">Service: ${serviceHtml}</td>
            </tr>
          </table>
          <h1 style="margin:20px 0 16px;font-size:22px;line-height:1.35;font-weight:bold;overflow-wrap:anywhere;">${titleHtml}</h1>
          <p style="margin:0;font-size:15px;line-height:1.7;color:#374151;overflow-wrap:anywhere;">${messageHtml}</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`

  return { subject, text, html }
}

function escapeHtml (value) {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
  return value.replace(/[&<>"']/g, character => entities[character])
}

module.exports = { buildEmailNotification }
