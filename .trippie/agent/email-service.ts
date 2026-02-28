import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import type { EmailPayload, AgentConfig } from './types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export class EmailService {
  private config: AgentConfig;

  constructor(config: AgentConfig) {
    this.config = config;
  }

  async send(payload: EmailPayload): Promise<void> {
    const html = this.buildHtml(payload);

    // Always save a local HTML copy
    const localPath = this.saveLocalCopy(payload, html);

    if (!this.config.email.resendApiKey) {
      console.log(
        `[Email] No RESEND_API_KEY set. Local copy saved: ${localPath}`
      );
      return;
    }

    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.config.email.resendApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: `${this.config.email.fromName} <${this.config.email.fromAddress}>`,
          to: [this.config.email.recipientEmail],
          subject: `[Trippie] ${payload.subject}`,
          html,
        }),
      });

      if (res.ok) {
        const data = (await res.json()) as { id: string };
        console.log(`[Email] Sent: ${payload.subject} (id: ${data.id})`);
      } else {
        const err = await res.text();
        console.error(`[Email] Resend API error (${res.status}): ${err}`);
        console.log(`[Email] Local copy saved: ${localPath}`);
      }
    } catch (err) {
      console.error('[Email] Send failed:', (err as Error).message);
      console.log(`[Email] Local copy saved: ${localPath}`);
    }
  }

  /** Save every email as a local HTML file so nothing is ever lost */
  private saveLocalCopy(payload: EmailPayload, html: string): string {
    try {
      const emailDir = path.join(__dirname, 'logs', 'emails');
      fs.mkdirSync(emailDir, { recursive: true });

      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const safeStatus = payload.status.replace(/[^a-z_]/g, '');
      const safeId = payload.featureId.replace(/[^a-zA-Z0-9-]/g, '-');
      const fileName = `${timestamp}_${safeStatus}_${safeId}.html`;
      const filePath = path.join(emailDir, fileName);

      fs.writeFileSync(filePath, html, 'utf-8');
      return filePath;
    } catch {
      return 'agent/logs/emails/';
    }
  }

  private buildHtml(payload: EmailPayload): string {
    const statusColor =
      payload.status === 'completed'
        ? '#22c55e'
        : payload.status === 'failed'
          ? '#ef4444'
          : payload.status === 'daily_summary'
            ? '#8b5cf6'
            : '#3b82f6';

    const statusLabel =
      payload.status === 'completed'
        ? 'COMPLETED'
        : payload.status === 'failed'
          ? 'FAILED'
          : payload.status === 'daily_summary'
            ? 'DAILY SUMMARY'
            : 'IN PROGRESS';

    const progressPercent =
      payload.overallProgress.total > 0
        ? Math.round(
            (payload.overallProgress.completed /
              payload.overallProgress.total) *
              100
          )
        : 0;

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>[Trippie] ${esc(payload.subject)}</title>
</head>
<body style="margin: 0; padding: 0; background: #f1f5f9; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background: #f1f5f9; padding: 24px 0;">
    <tr><td align="center">
      <table width="640" cellpadding="0" cellspacing="0" style="background: #ffffff; border-radius: 12px; overflow: hidden; box-shadow: 0 2px 8px rgba(0,0,0,0.08);">

        <!-- Header -->
        <tr>
          <td style="background: linear-gradient(135deg, #0ea5e9 0%, #6366f1 100%); padding: 28px 32px;">
            <h1 style="margin: 0; color: #ffffff; font-size: 22px; font-weight: 700; letter-spacing: -0.5px;">
              Trippie
            </h1>
            <p style="margin: 6px 0 0; color: rgba(255,255,255,0.85); font-size: 13px;">
              ${new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })} &bull; ${new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}
            </p>
          </td>
        </tr>

        <!-- Status Banner -->
        <tr>
          <td style="padding: 24px 32px 0;">
            <div style="background: ${statusColor}12; border-left: 4px solid ${statusColor}; padding: 16px 20px; border-radius: 0 8px 8px 0;">
              <span style="display: inline-block; background: ${statusColor}; color: #fff; font-size: 11px; font-weight: 700; padding: 3px 10px; border-radius: 4px; letter-spacing: 0.5px;">${statusLabel}</span>
              <p style="margin: 8px 0 0; font-size: 16px; font-weight: 600; color: #1e293b;">
                ${payload.featureId !== 'N/A' ? `Feature ${esc(payload.featureId)}: ` : ''}${esc(payload.featureTitle)}
              </p>
            </div>
          </td>
        </tr>

        <!-- Progress Overview -->
        <tr>
          <td style="padding: 24px 32px 0;">
            <h2 style="margin: 0 0 12px; color: #334155; font-size: 15px; font-weight: 600;">Progress Overview</h2>

            <!-- Progress Bar -->
            <div style="background: #e2e8f0; border-radius: 6px; height: 10px; margin-bottom: 16px; overflow: hidden;">
              <div style="background: linear-gradient(90deg, #22c55e 0%, #16a34a 100%); height: 10px; width: ${progressPercent}%; border-radius: 6px;"></div>
            </div>

            <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse: collapse;">
              <tr>
                <td style="padding: 12px 16px; border: 1px solid #e2e8f0; border-radius: 8px 0 0 0; background: #f8fafc; font-size: 13px; color: #64748b;">Total</td>
                <td style="padding: 12px 16px; border: 1px solid #e2e8f0; border-radius: 0 8px 0 0; font-size: 20px; font-weight: 700; color: #334155; text-align: center; background: #f8fafc;">${payload.overallProgress.total}</td>
              </tr>
              <tr>
                <td style="padding: 12px 16px; border: 1px solid #e2e8f0; font-size: 13px; color: #64748b;">Completed</td>
                <td style="padding: 12px 16px; border: 1px solid #e2e8f0; font-size: 20px; font-weight: 700; color: #22c55e; text-align: center;">${payload.overallProgress.completed} <span style="font-size: 12px; color: #94a3b8; font-weight: 400;">(${progressPercent}%)</span></td>
              </tr>
              <tr>
                <td style="padding: 12px 16px; border: 1px solid #e2e8f0; background: #f8fafc; font-size: 13px; color: #64748b;">Failed</td>
                <td style="padding: 12px 16px; border: 1px solid #e2e8f0; background: #f8fafc; font-size: 20px; font-weight: 700; color: ${payload.overallProgress.failed > 0 ? '#ef4444' : '#94a3b8'}; text-align: center;">${payload.overallProgress.failed}</td>
              </tr>
              <tr>
                <td style="padding: 12px 16px; border: 1px solid #e2e8f0; border-radius: 0 0 0 8px; font-size: 13px; color: #64748b;">Pending</td>
                <td style="padding: 12px 16px; border: 1px solid #e2e8f0; border-radius: 0 0 8px 0; font-size: 20px; font-weight: 700; color: #64748b; text-align: center;">${payload.overallProgress.pending}</td>
              </tr>
            </table>
          </td>
        </tr>

        ${this.buildTestSection(payload)}
        ${this.buildCodeSection(payload)}
        ${this.buildErrorSection(payload)}

        <!-- Footer -->
        <tr>
          <td style="padding: 24px 32px; border-top: 1px solid #e2e8f0; margin-top: 16px;">
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr>
                <td style="font-size: 12px; color: #94a3b8; line-height: 1.6;">
                  Generated by <strong>Trippie</strong><br/>
                  <a href="https://github.com/suvratbhat/Tripster-TheUltimateRoadtripBuddy" style="color: #0ea5e9; text-decoration: none;">github.com/suvratbhat/Tripster-TheUltimateRoadtripBuddy</a>
                  ${payload.status === 'daily_summary' ? '<br/><br/>Give Trippie feedback: <code>cd agent && npx tsx interactive-session.ts</code>' : ''}
                </td>
                <td style="text-align: right; font-size: 11px; color: #cbd5e1;">
                  ${new Date().toISOString()}
                </td>
              </tr>
            </table>
          </td>
        </tr>

      </table>
    </td></tr>
  </table>
</body>
</html>`;
  }

  private buildTestSection(payload: EmailPayload): string {
    if (!payload.testResults) return '';
    const tr = payload.testResults;
    const passRate =
      tr.total > 0 ? Math.round((tr.passed / tr.total) * 100) : 0;
    const barColor = tr.failed > 0 ? '#ef4444' : '#22c55e';

    return `
        <!-- Test Results -->
        <tr>
          <td style="padding: 24px 32px 0;">
            <h2 style="margin: 0 0 12px; color: #334155; font-size: 15px; font-weight: 600;">Test Results</h2>
            <div style="background: #f8fafc; border: 1px solid #e2e8f0; padding: 20px; border-radius: 8px;">

              <!-- Test Pass Bar -->
              <div style="background: #e2e8f0; border-radius: 4px; height: 8px; margin-bottom: 14px; overflow: hidden;">
                <div style="background: ${barColor}; border-radius: 4px; height: 8px; width: ${passRate}%;"></div>
              </div>

              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="font-size: 13px; padding: 4px 0;">
                    <strong style="color: #334155;">Total:</strong> <span style="color: #64748b;">${tr.total}</span>
                    &nbsp;&nbsp;
                    <strong style="color: #22c55e;">Passed:</strong> <span>${tr.passed}</span>
                    &nbsp;&nbsp;
                    <strong style="color: #ef4444;">Failed:</strong> <span>${tr.failed}</span>
                    &nbsp;&nbsp;
                    <strong style="color: #a78bfa;">Skipped:</strong> <span>${tr.skipped}</span>
                  </td>
                  <td style="text-align: right; font-size: 12px; color: #94a3b8;">
                    ${(tr.duration / 1000).toFixed(1)}s
                  </td>
                </tr>
              </table>

              ${
                tr.failedTests.length > 0
                  ? `
              <div style="margin-top: 14px; padding-top: 14px; border-top: 1px solid #e2e8f0;">
                <p style="margin: 0 0 6px; font-size: 13px; font-weight: 600; color: #ef4444;">Failed Tests:</p>
                ${tr.failedTests.map((t) => `<div style="font-size: 12px; color: #dc2626; padding: 3px 0; font-family: 'SF Mono', Monaco, monospace;">&#8226; ${esc(t)}</div>`).join('')}
              </div>`
                  : ''
              }

              <details style="margin-top: 14px;">
                <summary style="cursor: pointer; color: #64748b; font-size: 12px; font-weight: 500;">Show Raw Output</summary>
                <pre style="background: #1e293b; color: #e2e8f0; padding: 14px; border-radius: 6px; overflow-x: auto; font-size: 11px; margin-top: 8px; max-height: 250px; line-height: 1.5;">${esc(tr.output)}</pre>
              </details>
            </div>
          </td>
        </tr>`;
  }

  private buildCodeSection(payload: EmailPayload): string {
    if (!payload.codeSnippet) return '';
    return `
        <!-- Code Snippet -->
        <tr>
          <td style="padding: 24px 32px 0;">
            <h2 style="margin: 0 0 12px; color: #334155; font-size: 15px; font-weight: 600;">Code Snippet</h2>
            <pre style="background: #1e293b; color: #e2e8f0; padding: 18px; border-radius: 8px; overflow-x: auto; font-size: 11px; max-height: 400px; line-height: 1.6; font-family: 'SF Mono', Monaco, 'Cascadia Code', monospace;">${esc(payload.codeSnippet)}</pre>
          </td>
        </tr>`;
  }

  private buildErrorSection(payload: EmailPayload): string {
    if (!payload.errorDetails) return '';
    return `
        <!-- Error Details -->
        <tr>
          <td style="padding: 24px 32px 0;">
            <h2 style="margin: 0 0 12px; color: #ef4444; font-size: 15px; font-weight: 600;">Error Details</h2>
            <pre style="background: #fef2f2; color: #991b1b; padding: 18px; border-radius: 8px; overflow-x: auto; font-size: 12px; max-height: 300px; border: 1px solid #fecaca; line-height: 1.5; font-family: 'SF Mono', Monaco, 'Cascadia Code', monospace;">${esc(payload.errorDetails)}</pre>
          </td>
        </tr>`;
  }
}

function esc(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
