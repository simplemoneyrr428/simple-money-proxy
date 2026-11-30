// Public static pages for the App Store listing (privacy policy and support).
const STYLE = `body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;max-width:720px;margin:0 auto;padding:32px 20px;line-height:1.6;color:#0B1F3A;background:#fff}h1{font-size:1.8em;margin-bottom:.2em}h2{font-size:1.2em;margin-top:1.6em}a{color:#0B5FFF}.muted{color:#5a6b80;font-size:.9em}`;

function page(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} | Simple Money, Tech Stocks</title><style>${STYLE}</style></head><body>${body}<p class="muted"><a href="/privacy">Privacy Policy</a> · <a href="/support">Support</a> · <a href="https://simplemoneyrr.substack.com">Simple Money newsletter</a></p></body></html>`;
}

export const PRIVACY_HTML = page('Privacy Policy', `
<h1>Privacy Policy</h1>
<p class="muted">Simple Money, Tech Stocks (iOS app) · Effective November 30, 2026 (updated for notifications)</p>
<p>Simple Money, Tech Stocks is a simple stock watchlist. We built it to collect nothing about you.</p>
<h2>No accounts</h2>
<p>There is no sign-up and no login. You never give us your name, email, phone number, or any other personal information to use the app.</p>
<h2>No personal data collected</h2>
<p>We do not collect, store, sell, or share personal data. We do not collect your name, email, location, contacts, photos, financial accounts, or advertising identifiers.</p>
<h2>No tracking or ads</h2>
<p>The app has no advertising, no analytics or tracking SDKs, and does not track you across other apps or websites.</p>
<h2>Your watchlist stays on your device</h2>
<p>The list of stocks you follow is saved on your iPhone. If you turn on price-move alerts, a copy of the ticker symbols is kept with your anonymous push token on our server so we can alert you (see Notifications below). Deleting the app deletes the watchlist.</p>
<h2>Notifications (optional)</h2>
<p>If you turn on notifications, the app sends our server an anonymous push token (a random address issued by Apple and Expo that lets us deliver a notification to your iPhone), the ticker symbols on your watchlist, and your notification choices ("New posts" and "Big price moves") plus whether Pro is active. We use these only to send the alerts you asked for. The token is not linked to your name, email, or Apple ID, and we never sell or share it or use it for advertising or tracking. Notifications are delivered through Apple Push Notification service and the Expo push service. Turn notifications off in the app's About screen, or in iPhone Settings, to stop alerts; turning both alerts off deletes your token from our server, and tokens from devices that haven't opened the app in 60 days are deleted automatically.</p>
<h2>Where prices come from</h2>
<p>Stock prices, charts, and company details come from a third-party market data provider. The app requests them through our own server (simple-money-proxy.onrender.com), which only receives the ticker symbols being looked up. Our server does not log or keep personal information. Like any web server, our hosting provider may briefly process standard technical information such as IP addresses to deliver and secure the service; we do not use it to identify you.</p>
<h2>Children</h2>
<p>The app does not knowingly collect information from anyone, including children under 13.</p>
<h2>Not financial advice</h2>
<p>The app is for information only. Prices are indicative and may be delayed or differ from the official last sale. Nothing in the app is financial advice.</p>
<h2>Changes</h2>
<p>If this policy changes, we will update this page and the effective date above.</p>
<h2>Contact</h2>
<p>Questions? Email <a href="mailto:simplemoneyrr@gmail.com">simplemoneyrr@gmail.com</a>.</p>
`);

export const SUPPORT_HTML = page('Support', `
<h1>Support</h1>
<p class="muted">Simple Money, Tech Stocks (iOS app)</p>
<p>Need help or have an idea? Email <a href="mailto:simplemoneyrr@gmail.com">simplemoneyrr@gmail.com</a> and we will get back to you, usually within two business days.</p>
<h2>Common questions</h2>
<p><strong>Do I need an account?</strong> No. Open the app and start watching stocks.</p>
<p><strong>Why are prices labeled "indicative"?</strong> Prices come from a third-party data provider and can be delayed or differ slightly from the official last sale. Use your broker for trading decisions.</p>
<p><strong>Why aren't prices moving?</strong> Prices update live while the U.S. market is open (9:30 AM to 4:00 PM Eastern, Monday to Friday). Outside those hours you see the last close.</p>
<p><strong>Where is my watchlist saved?</strong> On your iPhone. If you turn on alerts, the ticker symbols are also kept with an anonymous push token on our server so we can send them.</p>
<p><strong>How do alerts work?</strong> "New posts" (free) tells you when Simple Money publishes a new post or note. "Big price moves" (Pro) tells you when a stock on your list is up or down 3% or more on the day during U.S. market hours, at most once per stock per day. Turn them on or off in the app's About screen.</p>
<p><strong>Is this financial advice?</strong> No. Simple Money is for information and education only.</p>
<h2>More from Simple Money</h2>
<p>Read the newsletter at <a href="https://simplemoneyrr.substack.com">simplemoneyrr.substack.com</a> and follow <a href="https://x.com/SimpleMoneyRR">@SimpleMoneyRR</a> on X.</p>
`);
