window.NEAR_CITIES = [
  {
    id: 'delhi', name: 'Delhi / Noida', center: [28.588, 77.285], zoom: 12,
    landmarks: [
      { name: 'Akshardham', kind: 'temple', point: [28.6125, 77.27722222], detail: 'Swaminarayan Akshardham, East Delhi, near Noida.', source: 'https://en.wikipedia.org/wiki/Akshardham_(Delhi)' },
      { name: 'India Gate', kind: 'monument', point: [28.61286389, 77.22930556], detail: 'The iconic war memorial on Kartavya Path, New Delhi.', source: 'https://en.wikipedia.org/wiki/India_Gate' },
      { name: 'Botanical Garden Metro', kind: 'train', point: [28.5642, 77.3348], detail: 'Blue and Magenta line interchange in Noida.', source: 'https://en.wikipedia.org/wiki/Botanical_Garden_metro_station' },
      { name: 'Noida Sector 18', kind: 'train', point: [28.57081289, 77.32611581], detail: 'Blue line metro stop near Atta Market and the Sector 18 shopping district.', source: 'https://en.wikipedia.org/wiki/Noida_Sector_18_metro_station' },
    ],
  },
  {
    id: 'bengaluru', name: 'Bengaluru', center: [12.957, 77.589], zoom: 13,
    landmarks: [
      { name: 'CHRIST Central Campus', kind: 'college', point: [12.93555, 77.605886], detail: 'CHRIST University, Central Campus on Hosur Road. Not the other Bengaluru campuses.', source: 'https://latitude.to/articles-by-country/in/india/6738/christ-university' },
      { name: 'KSR Bengaluru Station', kind: 'train', point: [12.97833333, 77.56944444], detail: 'Krantivira Sangolli Rayanna / Bengaluru City railway station, near Majestic.', source: 'https://en.wikipedia.org/wiki/Bengaluru_City_railway_station' },
      { name: 'Vidhana Soudha', kind: 'monument', point: [12.9796, 77.5906], detail: 'Karnataka\'s landmark legislature building.', source: 'https://en.wikipedia.org/wiki/Vidhana_Soudha' },
      { name: 'Lalbagh Gardens', kind: 'garden', point: [12.95, 77.59], detail: 'Lalbagh Botanical Garden, a green landmark in the heart of the city.', source: 'https://en.wikipedia.org/wiki/Lal_Bagh' },
    ],
  },
  {
    id: 'varanasi', name: 'Varanasi', center: [25.314, 82.993], zoom: 13,
    landmarks: [
      { name: 'Kashi Vishwanath', kind: 'temple', point: [25.310775, 83.01061389], detail: 'Shri Kashi Vishwanath Temple, near the Ganga in the old city.', source: 'https://en.wikipedia.org/wiki/Kashi_Vishwanath_Temple' },
      { name: 'Varanasi Junction', kind: 'train', point: [25.32694444, 82.98638889], detail: 'Varanasi Cantt railway station (BSB). Separate from Banaras station.', source: 'https://en.wikipedia.org/wiki/Varanasi_Junction_railway_station' },
      { name: 'Banaras Station', kind: 'train', point: [25.300001, 82.972079], detail: 'Banaras railway station (BSBS), formerly Manduadih. Separate from Varanasi Junction.', source: 'https://www.wikidata.org/wiki/Q6748220' },
      { name: 'Dashashwamedh Ghat', kind: 'ghat', point: [25.30716889, 83.01033639], detail: 'The riverside ghat known for its evening Ganga aarti.', source: 'https://en.wikipedia.org/wiki/Dashashwamedh_Ghat' },
    ],
  },
];

window.NEAR_LANDMARK_ICONS = {
  temple: '<path d="M5 26h22M7 22h18v4H7zM10 22V12h12v10M11 12l5-8 5 8M16 4V1m0 0h5l-5 3M14 22v-6h4v6M7 22v-7l3-3m15 10v-7l-3-3"/><path class="icon-accent" d="m16 6 3.5 6h-7z"/>',
  train: '<rect x="7" y="4" width="18" height="20" rx="5"/><path d="M11 4V2h10v2M7 15h18M10 28l3-4m9 4-3-4M10 28h12M16 7v7"/><rect class="icon-accent" x="10" y="8" width="12" height="6" rx="1"/><circle cx="11.5" cy="19.5" r="1"/><circle cx="20.5" cy="19.5" r="1"/>',
  college: '<path d="m3 9 13-6 13 6-13 6zM8 12v7c5 4 11 4 16 0v-7M28 10v10M5 28h22M8 24h16"/><path class="icon-accent" d="m6 9 10-4 10 4-10 4z"/>',
  monument: '<path d="M5 28h22M8 28V9h16v19M6 9h20V5H6zM11 5V2h10v3M12 28v-9a4 4 0 0 1 8 0v9M11 12h2m6 0h2"/><path class="icon-accent" d="M10 7h12M10 10v5m12-5v5"/>',
  garden: '<path d="M16 28V15M16 22C5 23 3 16 4 10c8-1 13 3 12 12M16 18C14 9 20 4 28 4c1 9-4 15-12 14M16 22l-7-7m7 3 7-8M9 28h14"/><path class="icon-accent" d="M19 11c2-3 5-4 6-4-1 4-3 7-6 7"/>',
  ghat: '<path d="M4 5h9v5h5v5h6v5h5M4 5v15M4 24c3-4 5 4 8 0s5 4 8 0 5 4 8 0M4 29c3-4 5 4 8 0s5 4 8 0 5 4 8 0"/><path class="icon-accent" d="M6 8h4v5h5v5h6"/>',
};
