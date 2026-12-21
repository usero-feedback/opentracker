// gtag is the heaviest script on the page, so it loads after the window load event and an idle moment
/** Pages whose address holds an invite token, or whose title is a board's name */
export const HIDDEN_FROM_ANALYTICS = /(\/|%2F)invite(\/|%2F)|^\/tracker\/(?!(new|import)\/?(\?|$))./i

export function GoogleAnalytics({ gaId }: { gaId: string }) {
	if (!/^G-[A-Z0-9]+$/.test(gaId)) return null

	// gtag reads the ga-disable flag before every send, so a getter keeps up as the app changes pages
	return (
		<script
			id='gtag-init'
			dangerouslySetInnerHTML={{
				__html: `
  Object.defineProperty(window, 'ga-disable-${gaId}', { get: () => ${String(HIDDEN_FROM_ANALYTICS)}.test(location.pathname + location.search) });
  window.dataLayer = window.dataLayer || [];
  function gtag(){dataLayer.push(arguments);}
  gtag('js', new Date());
  gtag('config', '${gaId}', { page_path: window.location.pathname });
  (function(){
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
