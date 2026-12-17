// gtag is the heaviest script on the page, so it loads after the window load event and an idle moment
export function GoogleAnalytics({ gaId }: { gaId: string }) {
	if (!/^G-[A-Z0-9]+$/.test(gaId)) return null

	return (
		<script
			id='gtag-init'
			dangerouslySetInnerHTML={{
				__html: `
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
