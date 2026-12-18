// No imports, so a plain node script can render it for a preview
export interface InviteEmailInput {
	inviterName: string
	projectName: string
	role: 'owner' | 'member' | 'viewer'
	url: string
}

export const INVITE_SUBJECT = "You're invited to a project on opentracker"

function escapeHtml(value: string): string {
	return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

const ROLE_LINE: Record<InviteEmailInput['role'], string> = {
	owner: 'You can change anything on the board and manage who is on it.',
	member: 'You can add, move and finish stories, comment and plan with the team.',
	viewer: 'You can see the board and every story, without changing anything.',
}

export function inviteEmail(input: InviteEmailInput): { subject: string; previewText: string; html: string; text: string } {
	// Names come from whoever signed up, so they stay out of the subject and the inbox preview
	const subject = INVITE_SUBJECT
	const previewText = 'Open the email to see the project and join it.'
	const inviter = escapeHtml(input.inviterName)
	const project = escapeHtml(input.projectName)
	const url = escapeHtml(input.url)
	const html = `<!DOCTYPE html>
<html lang="en">
<body style="margin:0;padding:0;background:#f3f1ec;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f1ec;padding:40px 16px;">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border:1px solid #e2ded5;border-radius:10px;">
<tr><td style="padding:36px 36px 8px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#1c1b19;">
<p style="margin:0 0 20px;font-family:'SF Mono',Menlo,Consolas,monospace;font-size:13px;color:#6b675e;">opentracker</p>
<h1 style="margin:0 0 14px;font-size:21px;line-height:1.35;font-weight:600;">${inviter} invited you to ${project}</h1>
<p style="margin:0 0 28px;font-size:15px;line-height:1.6;color:#45423c;">${ROLE_LINE[input.role]}</p>
<a href="${url}" style="display:inline-block;background:#1c1b19;color:#ffffff;text-decoration:none;font-size:15px;font-weight:600;padding:12px 22px;border-radius:7px;">Join ${project}</a>
</td></tr>
<tr><td style="padding:28px 36px 32px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;font-size:12px;line-height:1.6;color:#8a857a;">
The link works for 14 days. If you weren't expecting this, you can ignore it.
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`
	const text = `${input.inviterName} invited you to ${input.projectName} on opentracker.

${ROLE_LINE[input.role]}

Join ${input.projectName}: ${input.url}

The link works for 14 days. If you weren't expecting this, you can ignore it.`
	return { subject, previewText, html, text }
}
