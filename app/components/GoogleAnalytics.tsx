// gtag is the heaviest script on the page, so it loads after the window load event and an idle moment
/** Pages whose address holds an invite token or that reset a password, and boards, whose title is their name */
export const HIDDEN_FROM_ANALYTICS = /(\/|%2F)invite(\/|%2F)|^\/(forgot|reset)-password|^\/tracker\/(?!(new|import)\/?(\?|$))./i

export function GoogleAnalytics({ gaId }: { gaId: string }) {
	if (!/^G-[A-Z0-9]+$/.test(gaId)) return null

	// gtag reads the ga-disable flag before every send, so a getter keeps up as the app changes pages.
	// It also reports the previous page, so it never loads in a visit that starts on a hidden one or comes from one.
	return (
		<script
			id='gtag-init'
			dangerouslySetInnerHTML={{
				__html: `
  const pattern = ${String(HIDDEN_FROM_ANALYTICS)};
  const hidden = () => pattern.test(location.pathname + location.search);
  Object.defineProperty(window, 'ga-disable-${gaId}', { get: hidden });
  window.dataLayer = window.dataLayer || [];
  function gtag(){dataLayer.push(arguments);}
  gtag('js', new Date());
  gtag('config', '${gaId}');
  (function(){
    if (hidden() || pattern.test(document.referrer.replace(location.origin, ''))) return;
    function add(){
      var s = document.createElement('script');
      s.async = true;
      s.src = 'https://www.googletagmanager.com/gtag/js?id=${gaId}';
      document.head.appendChild(s);
    }
    function idle(){ 'requestIdleCallback' in window ? requestIdleCallback(add, { timeout: 4000 }) : setTimeout(add, 1); }
    if (document.readyState === 'complete') idle();
    else window.addEventListener('load', idle, { once: true });
  })();
`,
			}}
		></script>
	)
}
