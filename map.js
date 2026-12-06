const openTopoMap = L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', {
  maxZoom: 17,
  attribution: 'Map data: &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, <a href="http://viewfinderpanoramas.org">SRTM</a> | Map style: &copy; <a href="https://opentopomap.org">OpenTopoMap</a> (<a href="https://creativecommons.org/licenses/by-sa/3.0/">CC-BY-SA</a>)'
});

openTopoMap.addTo(map);

// One cluster group allows walks from different years to cluster together.
// Year filters add/remove their own markers from this shared group.
const walkCluster = L.markerClusterGroup({
  maxClusterRadius: 60,
  showCoverageOnHover: false,
  spiderfyOnMaxZoom: true,
  zoomToBoundsOnClick: true,
  disableClusteringAtZoom: 14
});
map.addLayer(walkCluster);

const statusEl = document.getElementById('status');
const controlsEl = document.getElementById('yearControls');
const yearLayers = new Map(); // year -> array of individual markers
const walkMarkers = new Map();
const yearCheckboxes = new Map();
let activeRoute = null;
let routeRequest = 0;
let allWalksBounds = null;

function safeText(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));
}

function safeLink(url, label) {
  if (!url || !/^https:\/\/[^\s"'<>]+$/i.test(String(url))) return '';
  return `<a href="${safeText(url)}" target="_blank" rel="noopener noreferrer">${safeText(label)}</a>`;
}

function popupHtml(p) {
  const rows = [
    ['Date', p.date], ['Distance', p.distance], ['Time', p.time],
    ['Ascent', p.ascent], ['Descent', p.descent],
    ['Rating', p.rating], ['Difficulty', p.difficulty]
  ].filter(([, value]) => value);
  const rowHtml = rows.map(([label, value]) =>
    `<div class="popup-row"><strong>${safeText(label)}:</strong> ${safeText(value)}</div>`
  ).join('');
  const links = [
    safeLink(p.walkPage, 'Walk page'),
    safeLink(p.outdooractive, 'Outdooractive route')
  ].filter(Boolean).join('');
  const routeLine = p.walkNumber !== undefined && p.walkNumber !== null
    ? `<div class="route-note">Select this marker to show its GPX track when available.</div>`
    : '';
  return `<div class="popup-title">${safeText(p.name)}</div>
    ${p.description ? `<div>${safeText(p.description)}</div>` : ''}
    ${rowHtml}<div class="popup-links">${links}</div>${routeLine}`;
}

function clearRoute() {
  routeRequest++;
  if (activeRoute) {
    map.removeLayer(activeRoute);
    activeRoute = null;
  }
  document.getElementById('walkNumberSearch').value = '';
  map.closePopup();
  if (allWalksBounds && allWalksBounds.isValid()) {
    map.fitBounds(allWalksBounds, { padding: [28, 28], maxZoom: 11 });
  }
  statusEl.textContent = 'Route cleared. Showing the full extent of the walk markers.';
}
document.getElementById('clearRoute').addEventListener('click', clearRoute);

document.getElementById('walkSearch').addEventListener('submit', event => {
  event.preventDefault();
  const input = document.getElementById('walkNumberSearch');
  const walkNumber = Number(input.value);
  if (!Number.isFinite(walkNumber) || walkNumber < 1) {
    statusEl.textContent = 'Please enter a valid walk number.';
    input.focus();
    return;
  }
  const match = walkMarkers.get(walkNumber);
  if (!match) {
    statusEl.textContent = `Walk ${walkNumber} was not found in the current map data.`;
    return;
  }

  // If its year is hidden, turn it back on and restore that year's markers.
  const checkbox = yearCheckboxes.get(match.year);
  const markers = yearLayers.get(match.year);
  if (checkbox && markers && !checkbox.checked) {
    checkbox.checked = true;
    walkCluster.addLayers(markers);
  }

  // At zoom 15 clustering is disabled, so the exact marker can be opened.
  map.setView(match.marker.getLatLng(), 15);
  match.marker.fire('click');
});

function gpxFileName(walkNumber) {
  // Pad the whole-number part, preserving decimal numbers (73.5 -> 073.5).
  const [whole, decimal] = String(walkNumber).split('.');
  const paddedNumber = whole.padStart(3, '0') + (decimal !== undefined ? `.${decimal}` : '');
  return `walk-${paddedNumber}.gpx`;
}

function showRoute(feature, marker) {
  const p = feature.properties || {};
  if (p.walkNumber === undefined || p.walkNumber === null || p.walkNumber === '') {
    statusEl.textContent = 'This marker has no walk number to match to a GPX file.';
    return;
  }
  const requestId = ++routeRequest;
  if (activeRoute) {
    map.removeLayer(activeRoute);
    activeRoute = null;
  }
  const fileName = gpxFileName(p.walkNumber);
  statusEl.textContent = `Loading route for ${p.name}…`;
  const route = new L.GPX(fileName, {
    async: true,
    marker_options: {
      startIconUrl: '',
      endIconUrl: '',
      shadowUrl: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet-gpx/1.7.0/pin-shadow.png'
    },
    polyline_options: { color: '#d12d2d', weight: 4, opacity: 0.85 }
  });
  route.on('loaded', event => {
    if (requestId !== routeRequest) return;
    activeRoute = event.target.addTo(map);
    map.fitBounds(event.target.getBounds(), { padding: [24, 24] });
    statusEl.textContent = `Showing GPX route: ${p.name}`;
    marker.openPopup();
  });
  route.on('error', () => {
    if (requestId !== routeRequest) return;
    statusEl.textContent = `No GPX file found for ${p.name} yet. The walk marker and its links are still available.`;
  });
}

async function findAvailableGpxFiles(features) {
  const walkNumbers = [...new Set(features
    .map(feature => feature.properties && feature.properties.walkNumber)
    .filter(number => Number.isFinite(number)))];
  const checks = await Promise.all(walkNumbers.map(async number => {
    const fileName = gpxFileName(number);
    try {
      const response = await fetch(fileName, { method: 'HEAD', cache: 'no-store' });
      return response.ok ? number : null;
    } catch (_) {
      return null;
    }
  }));
  return new Set(checks.filter(number => number !== null));
}

fetch('walks-data.geojson')
  .then(response => {
    if (!response.ok) throw new Error(`Could not load walk data (${response.status})`);
    return response.json();
  })
  .then(async data => {
    const availableGpxNumbers = await findAvailableGpxFiles(data.features);
    allWalksBounds = L.geoJSON(data).getBounds();
    if (allWalksBounds.isValid()) {
      map.fitBounds(allWalksBounds, { padding: [28, 28], maxZoom: 11 });
    }

    const years = [...new Set(data.features.map(f => String(f.properties.year)))].sort();
    let total = 0;
    const allMarkers = [];

    years.forEach(year => {
      const features = data.features.filter(f => String(f.properties.year) === year);
      const yearMarkers = [];

      features.forEach(feature => {
        const latlng = L.GeoJSON.coordsToLatLng(feature.geometry.coordinates);
        const properties = feature.properties || {};
        const walkNumber = properties.walkNumber;
        let marker;

        if (Number.isFinite(walkNumber) && availableGpxNumbers.has(walkNumber)) {
          marker = L.marker(latlng, {
            icon: L.divIcon({
              className: 'walk-number-icon',
              html: `<span>${safeText(walkNumber)}</span>`,
              iconSize: [30, 30],
              iconAnchor: [15, 15],
              popupAnchor: [0, -14]
            })
          });
        } else {
          // Use a small div-icon marker (rather than CircleMarker) so it can
          // participate in clustering while retaining the existing red-dot look.
          marker = L.marker(latlng, {
            icon: L.divIcon({
              className: '',
              html: '<span style="display:block;width:14px;height:14px;border:1.5px solid #8b1e2d;border-radius:50%;background:#e85b65;box-shadow:0 1px 3px rgba(0,0,0,.25);"></span>',
              iconSize: [14, 14],
              iconAnchor: [7, 7]
            })
          });
        }

        marker.bindPopup(popupHtml(properties), { maxWidth: 300 });
        marker.on('click', () => showRoute(feature, marker));
        yearMarkers.push(marker);
        allMarkers.push(marker);

        if (Number.isFinite(walkNumber)) {
          walkMarkers.set(walkNumber, { marker, year });
        }
      });

      yearLayers.set(year, yearMarkers);
      total += features.length;

      const label = document.createElement('label');
      label.className = 'year-toggle';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = true;
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) walkCluster.addLayers(yearMarkers);
        else walkCluster.removeLayers(yearMarkers);
      });
      yearCheckboxes.set(year, checkbox);
      label.append(checkbox, document.createTextNode(`${year} (${features.length})`));
      controlsEl.appendChild(label);
    });

    walkCluster.addLayers(allMarkers);
    statusEl.textContent = `${total} walk markers loaded across ${years.length} yearly layers. Zoom into 'clustered' layers to see walk pins. Select a marker to try its GPX track.`;
  })
  .catch(error => {
    console.error(error);
    statusEl.textContent = `Map data could not be loaded: ${error.message}`;
  });
