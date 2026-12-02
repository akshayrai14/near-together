import { test, expect } from '@playwright/test';

async function mockTiles(browserContext) {
  const requests = [];
  // Keep automated panning off the community tile servers.
  await browserContext.route(/^https:\/\/(?:[a-z]\.)?tile\.openstreetmap\.org\//, async route => {
    requests.push({ url: route.request().url(), headers: await route.request().allHeaders() });
    await route.fulfill({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64') });
  });
  return requests;
}

async function context(browser, geolocation = { latitude: 12.9716, longitude: 77.5946 }) {
  const browserContext = await browser.newContext({ permissions: ['geolocation'], geolocation, viewport: { width: 1440, height: 1100 } });
  await mockTiles(browserContext);
  return browserContext;
}

async function create(page, url = '/') {
  await page.goto(url);
  await page.getByRole('button', { name: 'Create our map' }).click();
  await expect(page.locator('.person.red .person-coordinates')).toContainText('12.97160');
  await expect(page.locator('#connection')).toHaveText('Connected');
}

test('two browsers sync red/yellow GPS, reject a third, persist color, and pause honestly', async ({ browser }) => {
  const redContext = await context(browser);
  const yellowContext = await context(browser, { latitude: 12.9816, longitude: 77.6146 });
  const thirdContext = await context(browser);
  const red = await redContext.newPage();
  const yellow = await yellowContext.newPage();
  const third = await thirdContext.newPage();
  const errors = [];
  red.on('pageerror', error => errors.push(error.message));
  yellow.on('pageerror', error => errors.push(error.message));
  try {
    await create(red);
    const invite = await red.evaluate(() => inviteLink);
    expect(invite).toContain('#room=');
    await yellow.goto(invite);
    await expect(yellow.locator('.person.yellow .you-tag')).toHaveText('YOU');
    await expect(red.locator('.person.yellow .person-coordinates')).toContainText('12.98160');
    await expect(red.locator('.location-dot')).toHaveCount(2);
    await expect(red.locator('.location-heart .heart-fill path')).toHaveCount(2);
    await expect(red.locator('.location-heart.red .heart-halo')).toHaveCSS('animation-name', 'pulse');
    await expect(yellow.locator('.location-dot')).toHaveCount(2);
    await red.setViewportSize({ width: 390, height: 844 });
    await red.getByRole('button', { name: 'Show both people on the map' }).click();
    await expect.poll(async () => {
      const cities = await red.locator('.city-switcher').boundingBox();
      const legend = await red.locator('.map-legend').boundingBox();
      const hearts = await red.locator('.location-heart').evaluateAll(elements => elements.map(element => {
        const box = element.getBoundingClientRect();
        return { top: box.top, bottom: box.bottom };
      }));
      return hearts.every(heart => heart.top >= cities.y + cities.height && heart.bottom <= legend.y);
    }).toBe(true);
    await red.setViewportSize({ width: 1440, height: 1100 });
    await expect(red.locator('.person.red .person-meta time').nth(2)).not.toHaveText('Not yet');
    await expect(red.locator('#invite-panel')).toBeHidden();
    await third.goto(invite);
    await expect(third.locator('#notice')).toContainText('Both seats are taken');
    await yellow.reload();
    await expect(yellow.locator('.person.yellow .you-tag')).toHaveText('YOU');
    await yellowContext.setGeolocation({ latitude: 12.9916, longitude: 77.6246 });
    await yellow.getByRole('button', { name: 'Refresh my location' }).click();
    await expect(red.locator('.person.yellow .person-coordinates')).toContainText('12.99160');
    await yellow.getByRole('button', { name: 'Pause location sharing' }).click();
    await expect(red.locator('.person.yellow .person-status')).toContainText('paused');
    await expect(red.locator('.location-dot.yellow')).toHaveClass(/stale/);
    await expect(red.locator('.location-heart.yellow .heart-halo')).toHaveCSS('animation-name', 'none');
    await yellow.reload();
    await expect(yellow.locator('#permission-message')).toContainText('Sharing is paused');
    await expect(yellow.locator('.person.yellow .person-coordinates')).toContainText('12.99160');
    await yellow.getByRole('button', { name: 'Share my location' }).click();
    await expect(red.locator('.person.yellow .person-status')).toContainText('Auto updates');
    await yellow.screenshot({ path: 'test-results/two-person-map.png', fullPage: true });
    await yellowContext.close();
    await expect(red.locator('.person.yellow .person-status')).toContainText('Last known');
    expect(errors).toEqual([]);
  } finally {
    await Promise.all([redContext.close(), yellowContext.close(), thirdContext.close()]);
  }
});

test('serverless polling shares updates, sleeps when hidden, and resumes without an event stream', async ({ browser }) => {
  const { browserContext: redContext } = await batteryContext(browser);
  const yellowContext = await context(browser, { latitude: 12.9816, longitude: 77.6146 });
  const red = await redContext.newPage();
  const yellow = await yellowContext.newPage();
  const requests = [];
  red.on('request', request => { if (request.url().includes('/api/')) requests.push(request.url()); });
  try {
    await red.clock.install();
    await create(red, 'http://localhost:3108');
    await yellow.goto(await red.evaluate(() => inviteLink));
    await expect(red.locator('.person.yellow .person-coordinates')).toContainText('12.98160');
    await red.clock.pauseAt(new Date(Date.now() + 500));
    await visibility(red, 'hidden');
    const requestCount = requests.length;
    await red.clock.runFor(300_000);
    expect(requests).toHaveLength(requestCount);
    expect(await red.evaluate(() => [pollTimer, locationTimer, displayTimer])).toEqual([null, null, null]);
    await yellowContext.setGeolocation({ latitude: 12.9916, longitude: 77.6246 });
    await yellow.getByRole('button', { name: 'Refresh my location' }).click();
    await expect(yellow.locator('.person.yellow .person-coordinates')).toContainText('12.99160');
    await visibility(red, 'visible');
    await red.clock.runFor(1);
    await expect(red.locator('.person.yellow .person-coordinates')).toContainText('12.99160');
    await expect(red.locator('#connection')).toHaveText('Connected');
    expect(requests.some(url => url.endsWith('/events'))).toBe(false);
  } finally { await red.clock.resume(); await Promise.all([redContext.close(), yellowContext.close()]); }
});

for (const port of [3107, 3108]) {
  test(`person one can replace person two without leaking the new map to the old seat (${port})`, async ({ browser }) => {
    const redContext = await context(browser);
    const oldContext = await context(browser, { latitude: 12.9816, longitude: 77.6146 });
    const newContext = await context(browser, { latitude: 12.9916, longitude: 77.6246 });
    const red = await redContext.newPage();
    const oldPerson = await oldContext.newPage();
    const newPerson = await newContext.newPage();
    try {
      await create(red, `http://localhost:${port}`);
      const oldInvite = await red.evaluate(() => inviteLink);
      await oldPerson.goto(oldInvite);
      await expect(red.locator('.person.yellow .person-coordinates')).toContainText('12.98160');
      await expect(oldPerson.locator('#replace-person')).toBeHidden();
      await red.getByRole('button', { name: 'Invite someone new' }).click();
      await red.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(red.locator('#pair-count')).toHaveText('2 / 2');
      await red.getByRole('button', { name: 'Invite someone new' }).click();
      await red.route('**/reset', route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Could not save your map' }) }), { times: 1 });
      await red.getByRole('button', { name: 'Remove person two' }).click();
      await expect(red.locator('#replace-error')).toContainText('Could not save your map');
      await expect(red.locator('#pair-count')).toHaveText('2 / 2');
      await red.getByRole('button', { name: 'Remove person two' }).click();
      await expect(red.locator('#replace-dialog')).not.toBeVisible();
      await expect(red.locator('#pair-count')).toHaveText('1 / 2');
      await expect(red.locator('.location-heart.yellow')).toHaveCount(0);
      await expect(red.locator('.person.red .person-coordinates')).toContainText('12.97160');
      await expect(oldPerson.locator('#welcome')).toBeVisible();
      await expect(oldPerson.locator('#notice')).toContainText('seat has been cleared');
      expect(await oldPerson.evaluate(() => [sharingEnabled, current, localStorage.getItem('near-room')])).toEqual([false, null, null]);
      const newInvite = await red.evaluate(() => inviteLink);
      expect(newInvite).not.toBe(oldInvite);
      await newPerson.goto(oldInvite);
      await expect(newPerson.locator('#notice')).toContainText('invalid');
      await newPerson.goto(newInvite);
      await expect(newPerson.locator('.person.yellow .you-tag')).toHaveText('YOU');
      await expect(red.locator('.person.yellow .person-coordinates')).toContainText('12.99160');
      await expect(red.locator('#pair-count')).toHaveText('2 / 2');
      await expect(oldPerson.locator('#workspace')).toBeHidden();
      await expect(oldPerson.locator('.person')).toHaveCount(0);
    } finally { await Promise.all([redContext.close(), oldContext.close(), newContext.close()]); }
  });
}

test('late polling responses cannot undo pause and polling failures recover visibly', async ({ browser }) => {
  const browserContext = await context(browser);
  const page = await browserContext.newPage();
  let release;
  try {
    await create(page, 'http://localhost:3108');
    let intercepted;
    const ready = new Promise(resolve => { intercepted = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    await page.route('**/api/rooms/*', async route => {
      const response = await route.fetch();
      intercepted();
      await gate;
      await route.fulfill({ response });
    }, { times: 1 });
    await ready;
    await page.getByRole('button', { name: 'Pause location sharing' }).click();
    await expect(page.locator('.person.red .person-status')).toContainText('paused');
    release();
    await expect.poll(() => page.evaluate(() => current.members[0].sharing)).toBe(false);
    await page.route('**/api/rooms/*', route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Temporary storage outage' }) }), { times: 1 });
    await expect(page.locator('#notice')).toContainText('Temporary storage outage');
    await expect(page.locator('#connection')).toHaveText('Connected');
    await expect(page.locator('#notice')).toBeHidden();
    await expect(page.locator('.person.red .person-status')).toContainText('paused');
  } finally { release?.(); await browserContext.close(); }
});

test('permission denial is visible and a later grant resumes location', async ({ browser }) => {
  const browserContext = await browser.newContext({ geolocation: { latitude: 12.9716, longitude: 77.5946 } });
  await mockTiles(browserContext);
  const page = await browserContext.newPage();
  try {
    const cdp = await browserContext.newCDPSession(page);
    const { targetInfo } = await cdp.send('Target.getTargetInfo');
    await cdp.send('Browser.setPermission', { permission: { name: 'geolocation' }, setting: 'denied', origin: 'http://localhost:3107', browserContextId: targetInfo.browserContextId });
    await page.goto('/');
    await page.getByRole('button', { name: 'Create our map' }).click();
    await expect(page.locator('#permission-message')).toContainText('blocked');
    await expect(page.locator('.location-dot')).toHaveCount(0);
    await cdp.send('Browser.setPermission', { permission: { name: 'geolocation' }, setting: 'granted', origin: 'http://localhost:3107', browserContextId: targetInfo.browserContextId });
    await expect.poll(() => page.evaluate(async () => (await navigator.permissions.query({ name: 'geolocation' })).state)).toBe('granted');
    await expect.poll(() => page.evaluate(() => sharingEnabled)).toBe(true);
    await expect(page.locator('.person.red .person-coordinates')).toContainText('12.97160');
    await expect(page.locator('.person.red .person-status')).toContainText('Auto updates');
    await expect(page.locator('.person.red .person-meta time').nth(1)).not.toHaveText('Not recorded');
  } finally { await browserContext.close(); }
});

test('reopening resumes location and mobile layout stays inside the viewport', async ({ browser }) => {
  const browserContext = await context(browser);
  const page = await browserContext.newPage();
  try {
    await create(page);
    await page.close();
    const reopened = await browserContext.newPage();
    await reopened.goto('/');
    await expect(reopened.locator('.person.red .you-tag')).toHaveText('YOU');
    await expect(reopened.locator('.person.red .person-status')).toContainText('Auto updates');
    await reopened.setViewportSize({ width: 390, height: 844 });
    await expect(reopened.locator('#map')).toBeVisible();
    expect(await reopened.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await reopened.emulateMedia({ reducedMotion: 'reduce' });
    await expect(reopened.locator('.heart-halo')).toHaveCSS('animation-name', 'none');
    await reopened.screenshot({ path: 'test-results/mobile-map.png', fullPage: true });
  } finally { await browserContext.close(); }
});

test('touch layouts keep actions reachable and maps usable from mobile to desktop', async ({ browser }) => {
  const browserContext = await browser.newContext({
    permissions: ['geolocation'], geolocation: { latitude: 12.9716, longitude: 77.5946 },
    viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true,
  });
  await mockTiles(browserContext);
  const page = await browserContext.newPage();
  const fits = () => page.evaluate(() => {
    const main = document.querySelector('main');
    return document.documentElement.scrollWidth <= innerWidth && main.scrollWidth <= main.clientWidth;
  });
  try {
    await page.goto('/');
    expect(await fits()).toBe(true);
    await page.screenshot({ path: 'test-results/mobile-welcome.png', fullPage: true });
    await page.getByRole('button', { name: 'Create our map' }).tap();
    await expect(page.locator('.person.red .person-coordinates')).toContainText('12.97160');
    for (const width of [360, 390, 680, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      expect(await fits(), `horizontal overflow at ${width}px`).toBe(true);
      const tabs = await page.locator('.city-tabs').boundingBox();
      const toggle = await page.locator('#toggle-landmarks').boundingBox();
      expect(tabs.x + tabs.width, `city controls overlap at ${width}px`).toBeLessThanOrEqual(toggle.x);
      if (width <= 680) {
        const actions = await page.locator('.action-buttons').boundingBox();
        const main = await page.locator('main').boundingBox();
        expect(main.y + main.height).toBeLessThanOrEqual(actions.y);
        for (const id of ['location-button', 'stop-button', 'fit-map']) {
          const box = await page.locator(`#${id}`).boundingBox();
          expect(box.width).toBeGreaterThanOrEqual(44);
          expect(box.height).toBeGreaterThanOrEqual(44);
        }
      }
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('[data-city="varanasi"]').tap();
    await expect(page.locator('#city-name')).toContainText('Varanasi');
    await page.locator('#toggle-landmarks').tap();
    await expect(page.locator('#toggle-landmarks')).toHaveAttribute('aria-pressed', 'false');
    await page.locator('#stop-button').tap();
    await expect(page.locator('#location-button')).toHaveText('Share my location');
    await page.locator('footer').scrollIntoViewIfNeeded();
    const refresh = page.locator('#location-button');
    const box = await refresh.boundingBox();
    expect(box.y + box.height).toBeLessThan(844);
    await refresh.tap();
    await expect(refresh).toHaveText('Refresh my location');
    await page.locator('#map').scrollIntoViewIfNeeded();
    await page.screenshot({ path: 'test-results/mobile-touch-map.png' });
    await page.setViewportSize({ width: 1440, height: 1100 });
    await page.screenshot({ path: 'test-results/desktop-refresh.png', fullPage: true });
  } finally { await browserContext.close(); }
});

test('offline locations become last-known immediately and resume after reconnecting', async ({ browser }) => {
  const browserContext = await context(browser);
  const page = await browserContext.newPage();
  try {
    await create(page);
    await expect(page.locator('.person.red .person-status')).toContainText('Auto updates');
    await browserContext.setOffline(true);
    await expect(page.locator('#connection')).toHaveText('Offline');
    await expect(page.locator('.person.red .person-status')).toContainText('Last known');
    await expect(page.locator('.location-heart')).toHaveClass(/stale/);
    await browserContext.setOffline(false);
    await expect(page.locator('#connection')).toHaveText('Connected', { timeout: 15_000 });
    await expect(page.locator('.person.red .person-status')).toContainText('Auto updates');
    await browserContext.setOffline(true);
    await expect(page.locator('#connection')).toHaveText('Offline');
    await page.getByRole('button', { name: 'Pause location sharing' }).click();
    await browserContext.setOffline(false);
    await expect(page.locator('#connection')).toHaveText('Connected');
    await expect(page.locator('.person.red .person-status')).toContainText('paused');
    await expect.poll(() => page.evaluate(() => sharingEnabled)).toBe(false);
  } finally { await browserContext.close(); }
});

test('pausing a seat stops sharing in all tabs of that browser', async ({ browser }) => {
  const browserContext = await context(browser);
  const first = await browserContext.newPage();
  const second = await browserContext.newPage();
  try {
    await create(first);
    await second.goto(first.url());
    await expect(second.getByRole('button', { name: 'Pause location sharing' })).toBeVisible();
    await first.getByRole('button', { name: 'Pause location sharing' }).click();
    await expect(second.getByRole('button', { name: 'Pause location sharing' })).toBeHidden();
    await expect.poll(() => second.evaluate(() => sharingEnabled)).toBe(false);
    await browserContext.setGeolocation({ latitude: 12.9916, longitude: 77.6246 });
    await expect(second.locator('.person.red .person-status')).toContainText('paused');
    await expect(second.locator('.person.red .person-coordinates')).toContainText('12.97160');
    await first.getByRole('button', { name: 'Share my location' }).click();
    await expect(second.getByRole('button', { name: 'Pause location sharing' })).toBeVisible();
    await expect(second.locator('.person.red .person-coordinates')).toContainText('12.99160');
  } finally { await browserContext.close(); }
});

async function batteryContext(browser, initialVisibility = 'visible') {
  const browserContext = await context(browser);
  let coordinates = { latitude: 12.9716, longitude: 77.5946, accuracy: 35 };
  let release;
  let held = false;
  await browserContext.exposeBinding('testPosition', async () => {
    if (held) await new Promise(resolve => { release = resolve; });
    return { coords: { ...coordinates }, timestamp: Date.now() };
  });
  await browserContext.addInitScript(initialState => {
    window.locationCalls = [];
    window.testVisibility = initialState;
    Object.defineProperty(document, 'visibilityState', { get: () => window.testVisibility });
    Object.defineProperty(document, 'hidden', { get: () => window.testVisibility === 'hidden' });
    navigator.geolocation.getCurrentPosition = (success, error, options) => {
      window.locationCalls.push(options);
      window.testPosition().then(success);
    };
    navigator.geolocation.watchPosition = () => { throw new Error('Continuous location watches must not be used.'); };
  }, initialVisibility);
  return {
    browserContext,
    setPosition: value => { coordinates = { ...coordinates, ...value }; },
    hold: () => { held = true; },
    release: () => { held = false; release?.(); },
  };
}

async function visibility(page, value) {
  await page.evaluate(state => {
    window.testVisibility = state;
    document.dispatchEvent(new Event('visibilitychange'));
  }, value);
}

test('battery saver samples every two minutes, skips unchanged uploads, and makes manual refresh precise', async ({ browser }) => {
  const { browserContext } = await batteryContext(browser);
  const page = await browserContext.newPage();
  const uploads = [];
  page.on('request', request => { if (request.url().endsWith('/location')) uploads.push(request); });
  try {
    await page.clock.install();
    await create(page);
    await page.clock.pauseAt(new Date(Date.now() + 500));
    expect(await page.evaluate(() => window.locationCalls)).toEqual([{ enableHighAccuracy: false, maximumAge: 120000, timeout: 10000 }]);
    const remaining = await page.evaluate(() => nextLocationAt - Date.now());
    await page.clock.runFor(remaining - 1);
    expect(await page.evaluate(() => window.locationCalls.length)).toBe(1);
    await page.clock.runFor(1);
    await expect.poll(() => page.evaluate(() => window.locationCalls.length)).toBe(2);
    await expect.poll(() => page.evaluate(() => activeLocationRequest === null)).toBe(true);
    await page.evaluate(() => outbound);
    expect(uploads).toHaveLength(1);
    await page.getByRole('button', { name: 'Refresh my location' }).click();
    await expect.poll(() => page.evaluate(() => window.locationCalls.length)).toBe(3);
    expect(await page.evaluate(() => window.locationCalls[2])).toEqual({ enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });
    await expect.poll(() => uploads.length).toBe(2);
  } finally { await page.clock.resume(); await browserContext.close(); }
});

test('hidden pages stop sampling, network updates, timers, and animation, then resume without rapid GPS checks', async ({ browser }) => {
  const { browserContext, setPosition } = await batteryContext(browser);
  const page = await browserContext.newPage();
  const requests = [];
  page.on('request', request => { if (request.url().includes('/api/')) requests.push(request); });
  try {
    await page.clock.install();
    await create(page);
    await page.clock.pauseAt(new Date(Date.now() + 500));
    await visibility(page, 'hidden');
    const requestCount = requests.length;
    expect(await page.evaluate(() => [locationTimer, displayTimer, events.readyState])).toEqual([null, null, 2]);
    await expect(page.locator('.heart-halo')).toHaveCSS('animation-play-state', 'paused');
    setPosition({ latitude: 12.9916, longitude: 77.6246 });
    await page.clock.runFor(300_000);
    expect(await page.evaluate(() => window.locationCalls.length)).toBe(1);
    expect(requests).toHaveLength(requestCount);
    await visibility(page, 'visible');
    await page.clock.runFor(1);
    await expect(page.locator('.person.red .person-coordinates')).toContainText('12.99160');
    await expect(page.locator('#connection')).toHaveText('Connected');
    expect(await page.evaluate(() => window.locationCalls.length)).toBe(2);
    await visibility(page, 'hidden');
    await visibility(page, 'visible');
    await page.clock.runFor(1000);
    expect(await page.evaluate(() => window.locationCalls.length)).toBe(2);
  } finally { await page.clock.resume(); await browserContext.close(); }
});

test('a location acquired after hiding is not uploaded and closed pages leave only last-known data', async ({ browser }) => {
  const { browserContext, setPosition, hold, release } = await batteryContext(browser);
  const page = await browserContext.newPage();
  const uploads = [];
  page.on('request', request => { if (request.url().endsWith('/location')) uploads.push(request); });
  try {
    await create(page);
    const savedUrl = page.url();
    hold();
    await page.getByRole('button', { name: 'Refresh my location' }).click();
    await expect.poll(() => page.evaluate(() => window.locationCalls.length)).toBe(2);
    await visibility(page, 'hidden');
    setPosition({ latitude: 12.9916, longitude: 77.6246 });
    release();
    await expect.poll(() => page.evaluate(() => activeLocationRequest === null)).toBe(true);
    expect(uploads).toHaveLength(1);
    await page.close();
    const room = new URLSearchParams(new URL(savedUrl).hash.slice(1)).get('room');
    const url = `${new URL(savedUrl).origin}/api/rooms/${room}`;
    const response = await browserContext.request.get(url);
    const saved = await response.json();
    expect(saved.members[0].location.latitude).toBe(12.9716);
    await expect.poll(async () => (await (await browserContext.request.get(url)).json()).members[0].connected).toBe(false);
  } finally { release(); await browserContext.close(); }
});

test('a map opened in a background tab waits until visible before requesting location or sync', async ({ browser }) => {
  const { browserContext } = await batteryContext(browser, 'hidden');
  const page = await browserContext.newPage();
  const streams = [];
  page.on('request', request => { if (request.url().endsWith('/events')) streams.push(request); });
  try {
    const origin = test.info().project.use.baseURL;
    const created = await browserContext.request.post(`${origin}/api/rooms`, { data: {} });
    const { roomId } = await created.json();
    await page.goto(`${origin}/#room=${roomId}`);
    await expect(page.locator('#workspace')).toBeVisible();
    expect(await page.evaluate(() => window.locationCalls.length)).toBe(0);
    expect(streams).toHaveLength(0);
    await visibility(page, 'visible');
    await expect(page.locator('.person.red .person-coordinates')).toContainText('12.97160');
    await expect(page.locator('#connection')).toHaveText('Connected');
    expect(await page.evaluate(() => window.locationCalls.length)).toBe(1);
  } finally { await browserContext.close(); }
});

test('position updates preserve the heart element and keyboard focus', async ({ browser }) => {
  const browserContext = await context(browser);
  const page = await browserContext.newPage();
  try {
    await create(page);
    const marker = page.locator('.near-marker');
    await marker.focus();
    const heart = await page.locator('.location-heart').elementHandle();
    await browserContext.setGeolocation({ latitude: 12.9916, longitude: 77.6246 });
    await page.evaluate(() => requestLocation({ precise: true }));
    await expect(page.locator('.person.red .person-coordinates')).toContainText('12.99160');
    expect(await heart.evaluate(element => element.isConnected)).toBe(true);
    await expect(marker).toBeFocused();
  } finally { await browserContext.close(); }
});

test('non-JSON hosting errors are visible and a retry recovers', async ({ browser }) => {
  const browserContext = await context(browser);
  const page = await browserContext.newPage();
  await page.route('**/api/rooms/*/location', route => route.fulfill({ status: 503, contentType: 'text/html', body: '<h1>Service unavailable</h1>' }), { times: 1 });
  try {
    await page.goto('/');
    await page.getByRole('button', { name: 'Create our map' }).click();
    await expect(page.locator('#notice')).toContainText('HTTP 503');
    await page.getByRole('button', { name: 'Refresh my location' }).click();
    await expect(page.locator('.person.red .person-coordinates')).toContainText('12.97160');
  } finally { await browserContext.close(); }
});

test('city shortcuts show illustrated, clickable landmarks without changing real locations', async ({ browser }) => {
  const browserContext = await context(browser);
  const page = await browserContext.newPage();
  const tileFailures = [];
  page.on('requestfailed', request => { if (request.url().includes('tile.openstreetmap.org')) tileFailures.push(request.failure()?.errorText); });
  try {
    await create(page);
    for (const [city, landmark, description] of [
      ['Varanasi', 'Kashi Vishwanath', 'Shri Kashi Vishwanath Temple'],
      ['Delhi / Noida', 'Akshardham', 'East Delhi'],
      ['Bengaluru', 'CHRIST Central Campus', 'Hosur Road'],
    ]) {
      await page.getByRole('button', { name: city, exact: true }).click();
      await expect(page.getByRole('button', { name: city, exact: true })).toHaveAttribute('aria-pressed', 'true');
      const marker = page.locator(`.reference-marker[title="${landmark}"]`);
      await expect(marker).toBeVisible();
      await marker.click();
      await expect(page.locator('.landmark-popup')).toContainText(description);
      await expect(page.locator('.landmark-popup')).toContainText('Reference landmark, not a live location');
      await page.getByRole('button', { name: 'Close popup' }).click();
      await expect(page.locator('.landmark-popup')).toHaveCount(0);
      await expect(page.locator('.person.red .person-coordinates')).toContainText('12.97160');
    }
    await page.locator('#toggle-landmarks').click();
    await expect(page.locator('.reference-marker')).toHaveCount(0);
    await expect(page.locator('.location-dot')).toHaveCount(1);
    await page.locator('#toggle-landmarks').click();
    await expect(page.locator('.reference-marker svg')).toHaveCount(12);
    await expect(page.locator('.leaflet-tile-loaded').first()).toBeVisible();
    await page.screenshot({ path: 'test-results/bengaluru-landmarks.png', fullPage: true });
    await page.getByRole('button', { name: 'Varanasi', exact: true }).click();
    await expect(page.locator('.reference-marker[title="Banaras Station"]')).toBeVisible();
    await expect(page.locator('.reference-marker[title="Varanasi Junction"]')).toBeVisible();
    await page.screenshot({ path: 'test-results/varanasi-landmarks.png', fullPage: true });
  } finally {
    if (tileFailures.length) console.log('Tile request failures:', [...new Set(tileFailures)]);
    await browserContext.close();
  }
});

test('tile requests use the canonical host and an origin-only referrer', async ({ browser }) => {
  const browserContext = await browser.newContext({ permissions: ['geolocation'], geolocation: { latitude: 12.9716, longitude: 77.5946 } });
  const requests = await mockTiles(browserContext);
  const page = await browserContext.newPage();
  try {
    await create(page);
    await expect.poll(() => requests.length).toBeGreaterThan(0);
    for (const request of requests) {
      expect(new URL(request.url).hostname).toBe('tile.openstreetmap.org');
      expect(request.headers.referer).toBe('http://localhost:3107/');
    }
    await expect(page.locator('.leaflet-tile').first()).toHaveAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
  } finally { await browserContext.close(); }
});
