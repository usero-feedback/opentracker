// No imports, so a plain node script can render it for a preview
/** The URL is ours and holds no characters HTML would need escaped. */
export function passwordResetEmail(
	url: string,
	validFor: '1 hour' | '24 hours',
): { subject: string; previewText: string; html: string; text: string } {
	const html = `<!DOCTYPE html>
<html lang="en">
<body style="margin:0;padding:0;background:#f3f1ec;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f1ec;padding:40px 16px;">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border:1px solid #e2ded5;border-radius:10px;">
<tr><td style="padding:36px 36px 8px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#1c1b19;">
<p style="margin:0 0 20px;font-family:'SF Mono',Menlo,Consolas,monospace;font-size:13px;color:#6b675e;">opentracker</p>
<h1 style="margin:0 0 14px;font-size:21px;line-height:1.35;font-weight:600;">Set a new password</h1>
<p style="margin:0 0 28px;font-size:15px;line-height:1.6;color:#45423c;">Someone asked for a new password for your opentracker account.</p>
<a href="${url}" style="display:inline-block;background:#1c1b19;color:#ffffff;text-decoration:none;font-size:15px;font-weight:600;padding:12px 22px;border-radius:7px;">Set a new password</a>
</td></tr>
<tr><td style="padding:28px 36px 32px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;font-size:13px;line-height:1.6;color:#6b675e;">
The link works once, for ${validFor}. If you didn't ask for it, ignore this email and your password stays the same.
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`
	const text = `Someone asked for a new password for your opentracker account.

Set a new password: ${url}

The link works once, for ${validFor}. If you didn't ask for it, ignore this email and your password stays the same.`
	return { subject: 'Set a new opentracker password', previewText: `The link works once, for ${validFor}.`, html, text }
}
