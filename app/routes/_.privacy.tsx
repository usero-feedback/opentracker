import type { ReactNode } from 'react'
import type { MetaFunction } from 'react-router'
import { formatPostDate } from '~/blog/posts'
import { GeneralErrorBoundary } from '~/components/GeneralErrorBoundary'
import { GITHUB_URL, SiteFooter } from '~/components/SiteFooter'
import { HOSTED_SITE, pageMeta, PRIVACY_UPDATED } from '~/utils/seo'

export const meta: MetaFunction = () =>
	HOSTED_SITE
		? pageMeta({
				title: 'Privacy · opentracker',
				description:
					'What opentracker stores about you, which services receive it, who can see your boards and how to get it deleted.',
				path: '/privacy',
			})
		: [{ title: 'Page not found' }, { name: 'robots', content: 'noindex' }]

// A self-hosted copy must not publish our policy as its own
export function loader() {
	if (!HOSTED_SITE) throw new Response('Not found', { status: 404 })
	return null
}

const linkStyle =
	'rounded text-blue-400 underline decoration-blue-400/40 underline-offset-4 hover:decoration-blue-400 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-blue-400'

function External({ href, children }: { href: string; children: ReactNode }) {
	return (
		<a href={href} target='_blank' rel='noreferrer' className={linkStyle}>
			{children}
		</a>
	)
}

function Email() {
	return (
		<a href='mailto:will@usero.io' className={linkStyle}>
			will@usero.io
		</a>
	)
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
	return (
		<section id={id} aria-labelledby={`${id}-title`} className='mt-14 scroll-mt-8 space-y-4'>
			<h2 id={`${id}-title`} className='text-2xl font-semibold tracking-tight text-slate-100'>
				{title}
			</h2>
			{children}
		</section>
	)
}

function Rows({ children }: { children: ReactNode }) {
	return <dl className='mb-6 divide-y divide-slate-800 border-y border-slate-800'>{children}</dl>
}

function Row({ name, children }: { name: ReactNode; children: ReactNode }) {
	return (
		<div className='grid gap-x-8 gap-y-1.5 py-5 md:grid-cols-[10rem_1fr]'>
			<dt className='min-w-0 font-medium text-slate-100 [overflow-wrap:anywhere]'>{name}</dt>
			<dd className='min-w-0 space-y-3'>{children}</dd>
		</div>
	)
}

export default function Privacy() {
	return (
		<>
			<main className='px-6 pt-10 pb-24 md:pt-16'>
				<article className='mx-auto max-w-[44rem] leading-[1.7] text-pretty text-slate-300 md:text-[1.0625rem]'>
					<h1 className='text-4xl font-semibold tracking-tight text-slate-50 md:text-5xl'>Privacy</h1>
					<p className='mt-4 text-sm text-slate-400'>
						Last updated <time dateTime={PRIVACY_UPDATED}>{formatPostDate(PRIVACY_UPDATED)}</time>
					</p>

					<div className='mt-10 space-y-4'>
						<p>
							I'm Will Smith and I run opentracker, the story board at tracker.usero.io. This page covers what it stores about
							you, who else receives it and how to get it deleted. If anything is unclear, email <Email />.
						</p>
						<p>Anyone can host their own copy of opentracker. This page is only about tracker.usero.io.</p>
					</div>

					<Section id='stored' title='What opentracker stores'>
						<Rows>
							<Row name='Your account'>
								<p>
									Your email address, your name if you add one on your profile, and when the account was created and last changed.
									If you set a password, only a salted hash of it is stored.
								</p>
							</Row>
							<Row name='Your boards'>
								<p>
									Everything you and your team put on them: stories, comments, labels, epics and settings. Each story also keeps
									its history: what changed, when, who changed it and the old text.
								</p>
							</Row>
							<Row name='Invites'>
								<p>
									The email address of each person invited and who invited them, plus a log of the invite emails sent. The log
									stays after an invite is revoked or its board is deleted.
								</p>
							</Row>
							<Row name='API keys'>
								<p>
									The name you give a key, its first 12 characters, and when it was created and last used. The full key is stored
									only as a hash.
								</p>
							</Row>
							<Row name='GitHub'>
								<p>
									If an owner connects GitHub, commits and pull requests that name a story add a comment with a link, the first
									line of the message or the title, and the author's name. GitHub usernames, repository addresses and commit ids
									are kept too.
								</p>
								<p>
									People on the board see all of the comment. Visitors to a public board see only that GitHub mentioned the story,
									and the pull request link if the repository isn't private.
								</p>
							</Row>
							<Row name='Webhooks'>
								<p>The URL, its signing secret and the results of the last 20 deliveries.</p>
							</Row>
						</Rows>
						<p>
							This is all kept in a Cloudflare database. Your IP address is used to limit logins, signups, searches and other
							requests. That count is held in memory, not in the database. If you ask for a password reset, scrambled versions of
							your IP address and email address are also stored, to limit how many are sent. They are deleted once they are a day
							old and someone asks again.
						</p>
					</Section>

					<Section id='google' title='If you sign in with Google'>
						<p>
							Google sends opentracker your email address and Google account id, and for a work or school account its domain.
							opentracker stores the first two. It uses the domain only to check that Google can vouch for the address.
						</p>
						<p>
							I use them to sign you in and to know which account is yours. They're sent over an encrypted connection and kept in
							a Cloudflare database, which encrypts what it stores. They stay there until your account is deleted, and you can
							email <Email /> to ask for that.
						</p>
						<p>
							opentracker never sees your Google password. It has no access to your Gmail, your Drive or anything else in your
							Google account.
						</p>
						<p>
							From then on your email address is treated like any other account's: people on your boards can see it, and the
							services below receive it where this page says so. I don't sell it, and I don't share it in any other way.
						</p>
						<p>
							opentracker's use of information received from Google APIs follows the{' '}
							<External href='https://developers.google.com/terms/api-services-user-data-policy'>
								Google API Services User Data Policy
							</External>
							, including the Limited Use requirements.
						</p>
					</Section>

					<Section id='visible' title='Who can see your boards'>
						<Rows>
							<Row name='Private boards'>
								<p>The people on them. They can see each other's names and email addresses.</p>
							</Row>
							<Row name='Public boards'>
								<p>
									Boards are private unless an owner makes them public. Anyone with the link can then read the stories, comments,
									epics and history without an account. Search engines can list them.
								</p>
								<p>
									Visitors see initials for story owners, taken from their email addresses, and no names on comments. In the
									history, old titles and descriptions are hidden. Text typed into a story or comment shows as written, so any
									name or email address in it is public too.
								</p>
							</Row>
							<Row name='Agents and scripts'>
								<p>An API key acts as you. Whatever you give one to can read and change the same boards you can.</p>
							</Row>
							<Row name='Webhooks'>
								<p>
									An owner can have a board's changes sent to a URL they choose. That includes comments, the email addresses of
									story owners and the name of whoever made the change.
								</p>
							</Row>
						</Rows>
					</Section>

					<Section id='services' title='Services that receive data'>
						<Rows>
							<Row name='Cloudflare'>
								<p>Hosts the site and the database, so everything above passes through it. It also keeps server logs.</p>
								<p>Cloudflare Web Analytics counts page views and measures how fast pages load. It sets no cookies.</p>
							</Row>
							<Row name='Amazon SES'>
								<p>
									Sends invite and password reset emails. It receives the recipient's address and the message. An invite has the
									board's name and the inviter's name and email address, or only the part before the @ if they haven't added a
									name.
								</p>
							</Row>
							<Row name='Google Analytics'>
								<p>
									Receives the pages you open, what you do on them such as scrolling, and your browser and device. It's off on
									boards and invite pages. If you're logged in it also receives your opentracker user id.
								</p>
								<p>Signing up and logging in are sent as events.</p>
							</Row>
							<Row name='Sentry'>
								<p>
									Receives error messages when something breaks on the server. They aren't labelled with your account, but a
									message can contain details of the request that failed.
								</p>
							</Row>
							<Row name='Usero'>
								<p>
									Runs the feedback button in the corner. I run Usero too, and it has{' '}
									<External href='https://usero.io/privacy'>its own privacy policy</External>. If you're logged in it receives
									your user id and email address when a page loads.
								</p>
								<p>
									If you send feedback it receives what you wrote, any screenshots you add, your email address if you choose to
									share it, and the address and title of the page you were on and the one before it. Usero's session replay is not
									turned on here.
								</p>
								<p>
									If you open opentracker from a Usero user test link, it records your microphone during the test if you allow it
									in your browser, and receives the notes and answers you type into the test, and your email address if you give
									one to be paid.
								</p>
							</Row>
						</Rows>
						<p>Your browser connects to Cloudflare, Google and Usero directly, so they also see your IP address.</p>
					</Section>

					<Section id='cookies' title='Cookies and browser storage'>
						<Rows>
							<Row name='__sessionTracker'>
								<p>
									Keeps you logged in. It holds your user id and email address and lasts 360 days, or until you log out or your
									password changes.
								</p>
							</Row>
							<Row name='ot_signed_in'>
								<p>
									Says that you're probably logged in, so the home page can send you to your boards. Also 360 days, or until you
									log out.
								</p>
							</Row>
							<Row name='_ga, _ga_VLB6CQX0L8'>
								<p>Set by Google Analytics to recognise your browser between visits. They are shared with usero.io.</p>
							</Row>
							<Row name='__google_attempt, __google_pending'>
								<p>
									Used while you sign in with Google. They can hold your Google account id and email address, and are removed when
									you finish or after an hour.
								</p>
							</Row>
							<Row name='__reset_destination'>
								<p>Remembers where you were going when you asked for a password reset. Lasts an hour.</p>
							</Row>
							<Row name='Local storage'>
								<p>
									Text you've typed into a story that isn't saved yet, so you don't lose it. If you're logged in, a random id from
									Usero. If you share your email address in the feedback form, that too. During a user test, its progress and any
									audio not sent yet.
								</p>
							</Row>
							<Row name='Session storage'>
								<p>
									An id for the tab, your scroll position and the result of an import. Your browser clears it when the tab closes.
								</p>
							</Row>
						</Rows>
					</Section>

					<Section id='deleting' title='Exporting and deleting'>
						<p>
							Owners and members can export a board as CSV or JSON from its sidebar. The JSON file has the comments and full
							history.
						</p>
						<p>
							Owners and members can delete a story, and its comments and history go with it. An owner can delete a whole board in
							its settings. You can revoke your API keys, leave a board that has another owner and change your password. You can
							change your email address too, unless your account is connected to Google.
						</p>
						<p>
							You can't delete your account or a single comment in opentracker yet. Email <Email /> and I'll delete it for you.
							Tell me if you also want your address removed from the history of boards you shared. Use the same address to ask
							what is stored about you, here or with the services above.
						</p>
						<p>Accounts and boards are never deleted on a schedule. They stay until you delete them or ask me to.</p>
					</Section>

					<Section id='changes' title='Changes to this page'>
						<p>
							The date at the top changes when the wording does. opentracker is open source, so you can check this page against{' '}
							<External href={GITHUB_URL}>the code on GitHub</External> and see earlier versions of it there.
						</p>
					</Section>
				</article>
			</main>
			<SiteFooter />
		</>
	)
}

export const ErrorBoundary = GeneralErrorBoundary
