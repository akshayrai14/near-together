/* global L */
const $ = id => document.getElementById(id);
let roomId;
let current;
let events;
let map;
let markers = new Map();
let accuracyCircles = new Map();
let fittedIds = '';
const LOCATION_INTERVAL = 120_000;
const RECENT_LOCATION_AGE = 180_000;
let sharingEnabled = false;
let locationTimer = null;
let displayTimer = null;
let activeLocationRequest = null;
let nextLocationAt = 0;
let trackingEpoch = 0;
let permissionConfirmed = false;
let permissionStatus;
let permissionReady = false;
let pendingPermissionGrant = false;
let foregroundController = new AbortController();
let outbound = Promise.resolve();
let locationBusy = false;
let pendingLocation;
let inviteLink;
let tileErrorShown = false;
let landmarkLayer;
let landmarksVisible = true;
let landmarkMarkers = [];
let mapMovedByUser = false;
let streamConnected = false;
let pollTimer = null;
let syncEpoch = 0;
let pollFailures = 0;
let pollError;

function foregroundActive() {
  return document.visibilityState === 'visible' && navigator.onLine;
}

const HEART_PATH = 'M16 28C12 24 3 18 3 10.5A7.5 7.5 0 0 1 16 5.4 7.5 7.5 0 0 1 29 10.5C29 18 20 24 16 28Z';
const heartSymbol = className => `<svg class="heart-symbol ${className}" viewBox="0 0 32 32" aria-hidden="true" focusable="false"><path d="${HEART_PATH}"/></svg>`;

for (const element of document.querySelectorAll('.legend-dot, .mini-dots i')) element.innerHTML = heartSymbol('decorative-heart');

function nearestCity(point) {
  return window.NEAR_CITIES.find(city => L.latLng(city.center).distanceTo(point) < 70_000);
}

function updateCityControls() {
  const city = nearestCity(map.getCenter());
  $('city-name').textContent = city ? `${city.name}, a little closer` : 'Our city, right now';
  for (const button of document.querySelectorAll('[data-city]')) button.setAttribute('aria-pressed', String(button.dataset.city === city?.id));
}

function selectCity(id) {
  const city = window.NEAR_CITIES.find(item => item.id === id);
  if (!map || !city) return;
  mapMovedByUser = true;
  map.setView(city.center, city.zoom);
  updateCityControls();
}

function initLandmarks() {
  map.createPane('landmarks').style.zIndex = '450';
  landmarkLayer = L.layerGroup().addTo(map);
  for (const city of window.NEAR_CITIES) {
    for (const landmark of city.landmarks) {
      const svg = `<svg viewBox="0 0 32 32" aria-hidden="true">${window.NEAR_LANDMARK_ICONS[landmark.kind]}</svg>`;
      const icon = L.divIcon({ className: 'reference-marker', html: `<span class="landmark-pin ${landmark.kind}">${svg}</span>`, iconSize: [36, 40], iconAnchor: [18, 38], popupAnchor: [0, -35] });
      const marker = L.marker(landmark.point, { icon, pane: 'landmarks', title: landmark.name, alt: `${landmark.name}, reference landmark`, riseOnHover: true });
      const popup = document.createElement('div');
      popup.className = 'landmark-popup';
      const title = document.createElement('strong');
      title.textContent = landmark.name;
      const detail = document.createElement('p');
      detail.textContent = landmark.detail;
      const link = document.createElement('a');
      link.href = landmark.source;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = 'About this place';
      const note = document.createElement('small');
      note.textContent = 'Reference landmark, not a live location';
      popup.append(title, detail, link, note);
      marker.bindPopup(popup).bindTooltip(landmark.name, { permanent: true, direction: 'bottom', offset: [0, 5], className: `landmark-label ${landmark.kind}` });
      landmarkMarkers.push(marker);
    }
  }
  const updateLandmarks = () => {
    const show = landmarksVisible && map.getZoom() >= 10;
    for (const marker of landmarkMarkers) {
      if (show && !landmarkLayer.hasLayer(marker)) marker.addTo(landmarkLayer);
      else if (!show && landmarkLayer.hasLayer(marker)) landmarkLayer.removeLayer(marker);
    }
  };
  map.on('zoomend', updateLandmarks);
  map.on('moveend', updateCityControls);
  map.on('dragstart', () => { mapMovedByUser = true; });
  $('toggle-landmarks').addEventListener('click', () => {
    landmarksVisible = !landmarksVisible;
    $('toggle-landmarks').setAttribute('aria-pressed', String(landmarksVisible));
    updateLandmarks();
  });
  updateLandmarks();
  updateCityControls();
}

function notice(message, isError = false) {
  $('notice').textContent = message;
  $('notice').classList.toggle('error', isError);
  $('notice').hidden = !message;
}

function readSetting(key) {
  try { return localStorage.getItem(key); }
  catch { notice('Browser storage is disabled. Save this page link to return to your map. Your seat also requires cookies.'); return null; }
}

function saveSetting(key, value) {
  try { localStorage.setItem(key, value); }
  catch { notice('Browser storage is disabled. Save this page link; automatic sharing preferences may not survive reopening.'); }
}

async function api(action = '', data, signal) {
  const response = await fetch(action.startsWith('/api/') ? action : `/api/rooms/${roomId}${action ? `/${action}` : ''}`, {
    method: data === undefined ? 'GET' : 'POST',
    credentials: 'same-origin',
    headers: data === undefined ? {} : { 'Content-Type': 'application/json' },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
  });
  if (!response.headers.get('content-type')?.includes('application/json')) throw new Error(`The server returned an unexpected response (HTTP ${response.status}). Please try again.`);
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error || 'The server could not complete this request.'), { status: response.status });
  return result;
}

function enqueue(operation) {
  const signal = foregroundController.signal;
  const request = outbound.then(() => {
    if (foregroundActive() && !signal.aborted) return operation(signal);
  });
  outbound = request.catch(error => {
    if (error.status === 401 && current) return revokeSeat();
    if (error.name !== 'AbortError') notice(`Could not sync: ${error.message}`, true);
  });
  return outbound;
}

function timeText(value) {
  return value ? new Date(value).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' }) : 'Not yet';
}

function ageText(timestamp) {
  if (!timestamp) return 'No location yet';
  const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (seconds < 10) return 'just now';
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

function isRecent(person) {
  return foregroundActive() && streamConnected && (person.id !== current.you || sharingEnabled) && person.connected && person.sharing && person.location && Date.now() - person.location.timestamp < RECENT_LOCATION_AGE;
}

function metaRow(label, value, missing = 'Not yet') {
  const row = document.createElement('div');
  row.className = 'meta-row';
  const name = document.createElement('span');
  name.textContent = label;
  const time = document.createElement('time');
  time.textContent = value ? timeText(value) : missing;
  if (value) time.dateTime = new Date(value).toISOString();
  row.append(name, time);
  return row;
}

function renderPeople() {
  if (!current) return;
  $('people').replaceChildren();
  for (const id of ['red', 'yellow']) {
    const person = current.members.find(item => item.id === id);
    const card = document.createElement('article');
    card.className = `person ${id}${person ? '' : ' placeholder'}`;
    const heading = document.createElement('div');
    heading.className = 'person-heading';
    const dot = document.createElement('span');
    dot.className = 'person-dot';
    dot.textContent = id === 'red' ? '01' : '02';
    const details = document.createElement('div');
    const name = document.createElement('span');
    name.className = 'person-title';
    name.textContent = person ? (id === 'red' ? 'Person one' : 'Person two') : 'Your person';
    if (id === current.you) {
      const you = document.createElement('span');
      you.className = 'you-tag';
      you.textContent = 'YOU';
      name.append(you);
    }
    const status = document.createElement('p');
    status.className = `person-status${person && isRecent(person) ? ' active' : ''}`;
    status.textContent = !person ? 'A yellow heart, waiting for you' : !person.location ? (person.connected ? 'Connected - not sharing yet' : 'Waiting for first location') : isRecent(person) ? `Auto updates / 2 min - ${ageText(person.location.timestamp)}` : `Last known - ${ageText(person.location.timestamp)}${person.sharing ? '' : ' / paused'}`;
    details.append(name, status);
    heading.append(dot, details);
    card.append(heading);
    if (person) {
      const meta = document.createElement('div');
      meta.className = 'person-meta';
      const grant = metaRow('Permission last given', person.permissionGrantedAt, 'Not recorded');
      grant.title = 'Recorded when this app observes a permission grant. Browsers do not reveal earlier grant dates.';
      meta.append(metaRow('Location updated', person.location?.timestamp), grant, metaRow('Access confirmed', person.permissionConfirmedAt));
      if (person.location) {
        const coordinates = document.createElement('span');
        coordinates.className = 'person-coordinates';
        coordinates.textContent = `${person.location.latitude.toFixed(5)}, ${person.location.longitude.toFixed(5)} / accuracy ~${Math.round(person.location.accuracy)}m`;
        meta.append(coordinates);
      }
      card.append(meta);
    }
    $('people').append(card);
  }
}

function initMap() {
  if (map || document.hidden) return;
  if (!window.L) {
    notice('The map library did not load. Reload this page or check the server installation.', true);
    return;
  }
  map = L.map('map', { zoomControl: false }).setView(window.NEAR_CITIES[0].center, window.NEAR_CITIES[0].zoom);
  L.control.zoom({ position: 'bottomleft' }).addTo(map);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors',
    maxZoom: 19,
    referrerPolicy: 'strict-origin-when-cross-origin',
  }).on('tileerror', () => {
    if (!tileErrorShown) {
      tileErrorShown = true;
      notice('Some map tiles could not load. Check your connection. Your shared coordinates and timestamps are still shown.');
    }
  }).addTo(map);
  initLandmarks();
  requestAnimationFrame(() => map.invalidateSize());
}

function fitMap() {
  if (!map || !markers.size) return;
  if (markers.size === 1) map.setView([...markers.values()][0].getLatLng(), 15);
  else map.fitBounds(L.featureGroup([...markers.values()]).getBounds().pad(0.35), { maxZoom: 16, paddingTopLeft: [40, 165], paddingBottomRight: [40, 90] });
}

function renderMap() {
  if (!map || !current) return;
  const located = current.members.filter(person => person.location);
  for (const [id, marker] of markers) {
    if (!located.some(person => person.id === id)) {
      marker.remove();
      markers.delete(id);
      accuracyCircles.get(id)?.remove();
      accuracyCircles.delete(id);
    }
  }
  $('map-empty').hidden = located.length > 0;
  $('map-status').textContent = located.length ? `${located.length} ${located.length === 1 ? 'location' : 'locations'} on your map` : 'Waiting for a location';
  for (const person of located) {
    const live = isRecent(person);
    const { latitude, longitude, accuracy, timestamp } = person.location;
    const latlng = [latitude, longitude];
    const label = person.id === current.you ? 'You' : 'Your person';
    const icon = L.divIcon({
      className: 'near-marker',
      html: `<div class="location-dot location-heart ${person.id}${live ? '' : ' stale'}">${heartSymbol('heart-halo')}${heartSymbol('heart-fill')}<span class="marker-label">${label}</span></div>`,
      iconSize: [30, 30], iconAnchor: [15, 16], popupAnchor: [0, -18],
    });
    if (!markers.has(person.id)) {
      markers.set(person.id, L.marker(latlng, { icon, title: `${label} (${person.id})`, alt: `${label}'s ${person.id} location heart` }).addTo(map));
      accuracyCircles.set(person.id, L.circle(latlng, { radius: accuracy, color: person.id === 'red' ? '#e76b65' : '#cda82f', fillOpacity: 0.07, weight: 1, opacity: 0.3, interactive: false }).addTo(map));
    }
    const marker = markers.get(person.id);
    marker.setLatLng(latlng);
    marker.getElement().querySelector('.location-heart').classList.toggle('stale', !live);
    marker.bindPopup(`<strong>${label} / ${person.id}</strong><br>${live ? 'Recent location / 2-minute updates' : 'Last-known location'}<br>${timeText(timestamp)}<br>Reported accuracy: ${Math.round(accuracy)} m`);
    accuracyCircles.get(person.id).setLatLng(latlng).setRadius(accuracy);
  }
  const ids = located.map(person => person.id).join(',');
  if (ids !== fittedIds && located.length) {
    fittedIds = ids;
    if (!mapMovedByUser) fitMap();
  }
}

function render(data) {
  if (current?.roomId === data.roomId && (current.version || 0) > (data.version || 0)) return;
  current = data;
  $('pair-count').textContent = `${data.members.length} / 2`;
  $('invite-panel').hidden = !data.invite;
  $('manage-pair').hidden = data.you !== 'red' || data.members.length < 2;
  inviteLink = data.invite ? `${location.origin}${location.pathname}#room=${roomId}&invite=${data.invite}` : null;
  renderPeople();
  renderMap();
}

function updateTrackingControls(message) {
  $('location-button').textContent = sharingEnabled ? 'Refresh my location' : 'Share my location';
  $('location-button').disabled = activeLocationRequest !== null;
  $('stop-button').hidden = !sharingEnabled;
  $('permission-message').textContent = message || (sharingEnabled ? 'Battery saver: one low-power location check every 2 minutes while visible. Refresh requests a precise position.' : 'Your browser will ask before sharing. You can pause anytime.');
}

async function flushLocation() {
  if (locationBusy) return;
  locationBusy = true;
  try {
    while (pendingLocation) {
      const { position, epoch, precise } = pendingLocation;
      pendingLocation = null;
      await enqueue(async signal => {
        if (epoch !== trackingEpoch) return;
        if (!permissionConfirmed || pendingPermissionGrant) {
          render(await api('permission', { newGrant: pendingPermissionGrant }, signal));
          permissionConfirmed = true;
          pendingPermissionGrant = false;
        }
        if (epoch !== trackingEpoch) return;
        const { latitude, longitude, accuracy } = position.coords;
        const own = current.members.find(person => person.id === current.you);
        const unchanged = own.location && own.location.latitude === latitude && own.location.longitude === longitude && own.location.accuracy === accuracy;
        if (precise || !unchanged) render(await api('location', { latitude, longitude, accuracy, timestamp: position.timestamp }, signal));
        else if (!own.sharing) render(await api('sharing', { enabled: true }, signal));
        updateTrackingControls();
      });
    }
  } finally { locationBusy = false; }
}

function stopTracking({ remember = true, message = 'Sharing is paused. Your last-known location remains visible to your person.' } = {}) {
  trackingEpoch++;
  sharingEnabled = false;
  clearTimeout(locationTimer);
  locationTimer = null;
  nextLocationAt = 0;
  pendingLocation = null;
  permissionConfirmed = false;
  if (remember) saveSetting(`near-paused-${roomId}`, 'yes');
  updateTrackingControls(message);
  renderPeople();
  renderMap();
  enqueue(async signal => render(await api('sharing', { enabled: false }, signal)));
}

function scheduleLocation() {
  clearTimeout(locationTimer);
  locationTimer = null;
  if (!sharingEnabled || !foregroundActive() || activeLocationRequest) return;
  locationTimer = setTimeout(() => requestLocation(), Math.max(0, nextLocationAt - Date.now()));
}

function requestLocation({ precise = false } = {}) {
  if (!sharingEnabled || !foregroundActive() || activeLocationRequest) return;
  clearTimeout(locationTimer);
  locationTimer = null;
  const request = { epoch: trackingEpoch };
  activeLocationRequest = request;
  nextLocationAt = Date.now() + LOCATION_INTERVAL;
  const finish = () => {
    if (activeLocationRequest === request) activeLocationRequest = null;
    updateTrackingControls();
    scheduleLocation();
  };
  navigator.geolocation.getCurrentPosition(position => {
    if (request.epoch === trackingEpoch && sharingEnabled && foregroundActive()) {
      pendingLocation = { position, epoch: request.epoch, precise };
      flushLocation();
    }
    finish();
  }, error => {
    const relevant = request.epoch === trackingEpoch && sharingEnabled && foregroundActive();
    if (relevant && error.code === 1) {
      stopTracking({ remember: false, message: 'Location is blocked. Allow location in this site\'s browser settings, then tap Share my location.' });
      notice('Location permission was denied or expired. If no prompt appears, enable it in your browser\'s site settings; websites cannot override a blocked permission.', true);
    } else if (relevant) {
      notice(error.code === 3 ? 'Your device could not find a location in time. The next battery-saving check is in 2 minutes, or use Refresh my location.' : 'Your device could not determine a location. Check device location services and try again.', true);
    }
    finish();
  }, { enableHighAccuracy: precise, maximumAge: precise ? 0 : LOCATION_INTERVAL, timeout: precise ? 15_000 : 10_000 });
  updateTrackingControls('Finding your location. Automatic checks use lower-power positioning; manual refresh requests higher accuracy.');
}

function startTracking({ precise = false, remember = false } = {}) {
  if (!window.isSecureContext || !navigator.geolocation) {
    notice('Location access requires HTTPS, or localhost on this device. Open a secure link to share your location.', true);
    return;
  }
  sharingEnabled = true;
  if (remember) saveSetting(`near-paused-${roomId}`, 'no');
  if (foregroundActive()) {
    notice('');
    if (precise) requestLocation({ precise: true });
    else scheduleLocation();
  }
  updateTrackingControls();
}

async function setupPermission() {
  if (navigator.permissions?.query) {
    try { permissionStatus = await navigator.permissions.query({ name: 'geolocation' }); }
    catch (error) {
      if (error.name !== 'TypeError' && error.name !== 'NotSupportedError') notice(`Could not check permission status: ${error.message}. Use Share my location to request access.`);
    }
  }
  if (permissionStatus) {
    let previousState = permissionStatus.state;
    permissionStatus.onchange = () => {
      const newlyGranted = permissionStatus.state === 'granted' && previousState !== 'granted';
      previousState = permissionStatus.state;
      if (newlyGranted) pendingPermissionGrant = true;
      if (permissionStatus.state === 'denied') stopTracking({ remember: false, message: 'Location permission is blocked. Allow access in browser site settings to resume.' });
      else if (readSetting(`near-paused-${roomId}`) !== 'yes') startTracking();
    };
  }
  permissionReady = true;
  if (readSetting(`near-paused-${roomId}`) === 'yes') updateTrackingControls('Sharing is paused on this browser. Tap Share my location to resume.');
  else if (permissionStatus?.state === 'denied') {
    updateTrackingControls('Location is blocked in browser site settings. Allow it there, then tap Share my location.');
    enqueue(async signal => render(await api('sharing', { enabled: false }, signal)));
  } else startTracking();
}

async function pollRoom(epoch) {
  const signal = foregroundController.signal;
  try {
    const data = await api('', undefined, signal);
    if (epoch !== syncEpoch || !foregroundActive() || signal.aborted) return;
    pollFailures = 0;
    streamConnected = true;
    $('connection').textContent = 'Connected';
    if (pollError && $('notice').textContent === pollError) notice('');
    pollError = null;
    render(data);
    if ((readSetting(`near-paused-${roomId}`) === 'yes' || permissionStatus?.state === 'denied') && current.members.find(person => person.id === current.you).sharing) {
      enqueue(async updateSignal => render(await api('sharing', { enabled: false }, updateSignal)));
    }
  } catch (error) {
    if (epoch !== syncEpoch || !foregroundActive() || signal.aborted) return;
    if (error.status === 401) return revokeSeat();
    pollFailures++;
    streamConnected = false;
    $('connection').textContent = 'Reconnecting';
    pollError = `Could not refresh the map: ${error.message} Showing last-known locations; retrying automatically.`;
    notice(pollError, true);
    renderPeople();
    renderMap();
  } finally {
    if (epoch === syncEpoch && foregroundActive() && !signal.aborted) {
      const interval = Math.max(250, current.sync.interval);
      pollTimer = setTimeout(() => { pollTimer = null; pollRoom(epoch); }, Math.min(60_000, interval * 2 ** Math.min(pollFailures, 2)));
    }
  }
}

function connectEvents() {
  events?.close();
  clearTimeout(pollTimer);
  pollTimer = null;
  const epoch = ++syncEpoch;
  streamConnected = false;
  $('connection').textContent = document.hidden ? 'Sleeping' : navigator.onLine ? 'Connecting' : 'Offline';
  renderPeople();
  renderMap();
  if (!foregroundActive()) return;
  if (current.sync?.mode === 'poll') {
    pollRoom(epoch);
    return;
  }
  events = new EventSource(`/api/rooms/${roomId}/events`);
  const source = events;
  events.onopen = () => {
    if (source !== events || !foregroundActive()) return;
    streamConnected = true;
    $('connection').textContent = 'Connected';
    if (readSetting(`near-paused-${roomId}`) === 'yes' || permissionStatus?.state === 'denied') {
      if (current.members.find(person => person.id === current.you).sharing) enqueue(async signal => render(await api('sharing', { enabled: false }, signal)));
    }
    renderPeople();
    renderMap();
  };
  events.onmessage = event => { if (source === events && foregroundActive()) render(JSON.parse(event.data)); };
  events.addEventListener('seat-revoked', () => { if (source === events) revokeSeat(); });
  events.onerror = () => {
    if (source !== events || !foregroundActive()) return;
    streamConnected = false;
    $('connection').textContent = navigator.onLine ? 'Reconnecting' : 'Offline';
    renderPeople();
    renderMap();
    if (events.readyState === EventSource.CLOSED) {
      notice('The live connection could not be opened. Close any extra app tabs and refresh to retry. Last-known locations remain visible.', true);
      enqueue(async signal => render(await api('', undefined, signal)));
    }
  };
}

function revokeSeat() {
  suspendForeground();
  events = null;
  sharingEnabled = false;
  nextLocationAt = 0;
  permissionConfirmed = false;
  permissionReady = false;
  pendingPermissionGrant = false;
  if (permissionStatus) permissionStatus.onchange = null;
  permissionStatus = undefined;
  try {
    if (localStorage.getItem('near-room') === roomId) localStorage.removeItem('near-room');
    localStorage.removeItem(`near-paused-${roomId}`);
  } catch { notice('Browser storage is disabled. Your old map link may remain saved on this browser.'); }
  for (const marker of markers.values()) marker.remove();
  for (const circle of accuracyCircles.values()) circle.remove();
  markers.clear();
  accuracyCircles.clear();
  fittedIds = '';
  current = null;
  roomId = undefined;
  inviteLink = undefined;
  $('people').replaceChildren();
  $('invite-input').value = '';
  $('workspace').hidden = true;
  $('welcome').hidden = false;
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  history.replaceState(null, '', location.pathname);
  notice('Your yellow seat has been cleared by person one. Ask for a new invite to join again, or create your own map.');
}

async function openRoom(data) {
  roomId = data.roomId;
  saveSetting('near-room', roomId);
  history.replaceState(null, '', `#room=${roomId}`);
  $('welcome').hidden = true;
  $('workspace').hidden = false;
  initMap();
  render(data);
  resumeForeground();
  await setupPermission();
}

$('create-pair').addEventListener('click', async () => {
  $('create-pair').disabled = true;
  notice('');
  try { await openRoom(await api('/api/rooms', {})); }
  catch (error) { notice(error.message, true); }
  finally { $('create-pair').disabled = false; }
});
$('location-button').addEventListener('click', () => startTracking({ precise: true, remember: true }));
$('stop-button').addEventListener('click', () => stopTracking());
$('fit-map').addEventListener('click', fitMap);
for (const button of document.querySelectorAll('[data-city]')) button.addEventListener('click', () => selectCity(button.dataset.city));
$('copy-invite').addEventListener('click', async () => {
  if (!inviteLink) return;
  try {
    await navigator.clipboard.writeText(inviteLink);
    $('copy-status').textContent = 'Copied. Send it privately to your person.';
  } catch {
    $('invite-input').value = inviteLink;
    $('invite-dialog').showModal();
    $('invite-input').select();
  }
});
$('close-dialog').addEventListener('click', () => $('invite-dialog').close());
$('replace-person').addEventListener('click', () => {
  $('replace-error').hidden = true;
  $('replace-dialog').showModal();
});
$('replace-dialog').addEventListener('cancel', event => { if ($('confirm-replace').disabled) event.preventDefault(); });
$('confirm-replace').addEventListener('click', async () => {
  $('confirm-replace').disabled = true;
  $('cancel-replace').disabled = true;
  try {
    render(await api('reset', {}));
    $('replace-dialog').close();
    $('copy-invite').focus();
    notice('The yellow seat has been cleared. Copy the fresh invite link and send it privately to someone new.');
  } catch (error) {
    $('replace-error').textContent = error.message;
    $('replace-error').hidden = false;
  } finally {
    $('confirm-replace').disabled = false;
    $('cancel-replace').disabled = false;
  }
});
window.addEventListener('offline', () => {
  suspendForeground();
  notice('You are offline. Showing last-known locations; new positions cannot sync until you reconnect.');
  renderPeople();
  renderMap();
});
window.addEventListener('online', () => {
  resumeForeground();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) suspendForeground();
  else resumeForeground();
});
window.addEventListener('pagehide', suspendForeground);
window.addEventListener('pageshow', event => { if (event.persisted) resumeForeground(); });
window.addEventListener('hashchange', () => {
  const params = new URLSearchParams(location.hash.slice(1));
  if (params.has('room') || params.has('invite')) location.reload();
});
window.addEventListener('storage', event => {
  if (!current || event.key !== `near-paused-${roomId}`) return;
  if (event.newValue === 'yes') stopTracking({ remember: false });
  else if (event.newValue === 'no' && permissionStatus?.state !== 'denied') startTracking();
});

function suspendForeground() {
  document.body.classList.toggle('page-hidden', document.hidden);
  trackingEpoch++;
  pendingLocation = null;
  clearTimeout(locationTimer);
  locationTimer = null;
  clearInterval(displayTimer);
  displayTimer = null;
  clearTimeout(pollTimer);
  pollTimer = null;
  syncEpoch++;
  foregroundController.abort();
  events?.close();
  streamConnected = false;
  $('connection').textContent = document.hidden ? 'Sleeping' : 'Offline';
  renderPeople();
  renderMap();
}

function resumeForeground() {
  document.body.classList.toggle('page-hidden', document.hidden);
  if (!current || !foregroundActive()) return;
  if (foregroundController.signal.aborted) foregroundController = new AbortController();
  initMap();
  clearInterval(displayTimer);
  displayTimer = setInterval(() => { renderPeople(); renderMap(); }, 30_000);
  connectEvents();
  if (permissionReady && readSetting(`near-paused-${roomId}`) !== 'yes' && permissionStatus?.state !== 'denied') startTracking();
}

async function bootstrap() {
  $('create-pair').disabled = true;
  try { await restoreRoom(); }
  finally { $('create-pair').disabled = false; }
}

async function restoreRoom() {
  const params = new URLSearchParams(location.hash.slice(1));
  roomId = params.get('room') || readSetting('near-room');
  if (!roomId) return;
  if (!/^[a-f0-9]{24}$/.test(roomId)) {
    notice('This map link is invalid. Ask your person for a new invite.', true);
    return;
  }
  const invite = params.get('invite');
  try {
    const data = await api(invite ? 'join' : '', invite ? { invite } : undefined);
    await openRoom(data);
    if (invite && data.you === 'red') notice('You already have the red seat. Send the invite to a different browser or device for your person to join as yellow.');
  } catch (error) { notice(error.message, true); }
}
bootstrap();
