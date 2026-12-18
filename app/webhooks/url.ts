const URL_MAX = 2000

export interface UrlRules {
	/** Dev servers may send to http and localhost */
	dev: boolean
	/** Where opentracker itself is served, as host or host:port */
	ownHosts: readonly string[]
}

const LOOPBACK = new Set(['localhost', '127.0.0.1'])
const LOCAL_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa']

// [first address, prefix length] of every IPv4 range that is not the public internet
const RESERVED_IPV4: ReadonlyArray<readonly [string, number]> = [
	['0.0.0.0', 8],
	['10.0.0.0', 8],
	['100.64.0.0', 10],
	['127.0.0.0', 8],
	['169.254.0.0', 16],
	['172.16.0.0', 12],
	['192.0.0.0', 24],
	['192.0.2.0', 24],
	['192.88.99.0', 24],
	['192.168.0.0', 16],
	['198.18.0.0', 15],
	['198.51.100.0', 24],
	['203.0.113.0', 24],
	['224.0.0.0', 3],
]

const ipv4Number = (ip: string) => ip.split('.').reduce((n, part) => n * 256 + Number(part), 0)

function isReservedIpv4(ip: string): boolean {
	const address = ipv4Number(ip)
	return RESERVED_IPV4.some(([start, prefix]) => {
		const size = 2 ** (32 - prefix)
		return Math.floor(address / size) === Math.floor(ipv4Number(start) / size)
	})
}

// URL has already turned 0x7f.1, 2130706433 and the like into dotted form
function isPrivateHost(hostname: string): boolean {
	// IPv6 literals all count as private: too many ways to write an IPv4 address inside one
	if (hostname.startsWith('[')) return true
	if (/^\d+\.\d+\.\d+\.\d+$/.test(hostname)) return isReservedIpv4(hostname)
	return !hostname.includes('.') || LOCAL_SUFFIXES.some(suffix => hostname.endsWith(suffix))
}

/** Why events can't be sent to this URL; null when they can. */
export function webhookUrlError(value: string, { dev, ownHosts }: UrlRules): string | null {
	if (value.length > URL_MAX || !URL.canParse(value)) return 'Enter a full URL, like https://example.com/hook.'
	const url = new URL(value)
	const hostname = url.hostname.replace(/\.+$/, '')
	if (url.protocol !== 'https:' && !(dev && url.protocol === 'http:')) return 'The URL must start with https://.'
	if (url.username !== '' || url.password !== '') return 'Leave the username and password out of the URL.'
	// Dev servers share localhost with the receiver, so there the port tells them apart
	const own = dev
		? ownHosts.includes(url.host)
		: ownHosts.some(host => URL.canParse(`https://${host}`) && new URL(`https://${host}`).hostname === hostname)
	if (own) return "Webhooks can't point back at opentracker."
	if (dev && LOOPBACK.has(hostname)) return null
	return isPrivateHost(hostname) ? 'The URL must be on the public internet.' : null
}
