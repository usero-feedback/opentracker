import { describe, expect, it } from 'vitest'
import { webhookUrlError } from './url'

const prod = { dev: false, ownHosts: ['tracker.usero.io'] }
const dev = { dev: true, ownHosts: ['localhost:5173'] }

describe('webhook URLs', () => {
	it.each([
		'https://example.com/hook',
		'https://hooks.example.com:8443/a?b=c',
		'https://8.8.8.8/hook',
		'https://172.32.0.1/hook',
		'https://usero.io/hook',
	])('takes %s', url => {
		expect(webhookUrlError(url, prod)).toBeNull()
	})

	it.each([
		['not a url', /full URL/],
		['ftp://example.com', /https/],
		['http://example.com/hook', /https/],
		['https://user:pass@example.com', /password/],
		['https://localhost/hook', /public/],
		['https://localhost./hook', /public/],
		['https://app.localhost/hook', /public/],
		['https://printer.local', /public/],
		['https://metadata.google.internal', /public/],
		['https://intranet/hook', /public/],
		['https://127.0.0.1', /public/],
		['https://2130706433', /public/],
		['https://0x7f.1', /public/],
		['https://0.0.0.0', /public/],
		['https://10.1.2.3', /public/],
		['https://100.64.0.1', /public/],
		['https://169.254.169.254/latest/meta-data', /public/],
		['https://172.16.0.1', /public/],
		['https://172.31.255.255', /public/],
		['https://192.168.1.1', /public/],
		['https://224.0.0.1', /public/],
		['https://255.255.255.255', /public/],
		['https://[::1]/hook', /public/],
		['https://[::ffff:10.0.0.1]/hook', /public/],
		['https://tracker.usero.io/mcp', /opentracker/],
		['https://TRACKER.usero.io.:8443/mcp', /opentracker/],
		[`https://example.com/${'a'.repeat(2000)}`, /full URL/],
	])('refuses %s', (url, reason) => {
		expect(webhookUrlError(url, prod)).toMatch(reason)
	})

	it('allows http and localhost only on a dev server, and still not itself or the local network', () => {
		expect(webhookUrlError('http://localhost:9999/hook', dev)).toBeNull()
		expect(webhookUrlError('http://127.0.0.1:9999/hook', dev)).toBeNull()
		expect(webhookUrlError('http://localhost:9999/hook', prod)).toMatch(/https/)
		expect(webhookUrlError('https://localhost:9999/hook', prod)).toMatch(/public/)
		expect(webhookUrlError('http://localhost:5173/mcp', dev)).toMatch(/opentracker/)
		expect(webhookUrlError('http://192.168.1.1/hook', dev)).toMatch(/public/)
	})
})
