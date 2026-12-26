import type { RadioStation } from "./types";
import { canonicalizeState, parseLanguages } from "./options";

/**
 * Editorially curated stations whose streams were checked reachable over HTTPS
 * with a browser-playable audio/HLS content type. This catalog is the verified
 * fallback when Radio Browser is slow, rate-limited or unreachable — it is
 * never mixed with unverified guesses.
 *
 * Radio Browser stays the primary discovery source for the moving pool
 * (trending/similar); these ids make the Popular and All India Radio sections
 * deterministic, and give Trending a real playable fallback.
 */

interface CuratedSeed {
  slug: string;
  name: string;
  countryCode: string;
  state?: string | null;
  /** Raw language list, parsed into canonical keys below. */
  language: string;
  tags: string[];
  streamUrl: string;
  codec: RadioStation["codec"];
  bitrate: number;
  favicon?: string | null;
  homepage?: string | null;
  official?: boolean;
  description?: string;
}

const POPULAR_SEEDS: CuratedSeed[] = [
  {
    slug: "club-mirchi",
    name: "Club Mirchi",
    countryCode: "IN",
    state: "Maharashtra",
    language: "Hindi",
    tags: ["mirchi", "bollywood", "hits", "mumbai"],
    streamUrl: "https://mirchiplaylive.akamaized.net/hls/live/2036929-b/MUM/CLUBMI_Auto.m3u8",
    codec: "hls",
    bitrate: 64,
    homepage: "https://www.mirchi.in/",
    official: true,
    description: "Non-stop Bollywood hits from Radio Mirchi",
  },
  {
    slug: "radio-mirchi-chennai",
    name: "Radio Mirchi 98.3 Chennai",
    countryCode: "IN",
    state: "Tamil Nadu",
    language: "Tamil",
    tags: ["mirchi", "tamil", "kollywood", "chennai"],
    streamUrl: "https://listen.openstream.co/4543/audio",
    codec: "aac+",
    bitrate: 128,
    homepage: "https://www.mirchi.in/",
    description: "Tamil hits and Mirchi Chennai shows",
  },
  {
    slug: "radio-city-chennai",
    name: "Radio City 91.1 Chennai",
    countryCode: "IN",
    state: "Tamil Nadu",
    language: "Tamil",
    tags: ["radio city", "tamil", "chennai", "hits"],
    streamUrl: "https://listen.openstream.co/4426/audio",
    codec: "aac+",
    bitrate: 64,
    homepage: "https://www.radiocity.in/",
    description: "Tamil film music and Radio City Chennai",
  },
  {
    slug: "hindi-gold-radio",
    name: "Hindi Gold Radio",
    countryCode: "IN",
    language: "Hindi",
    tags: ["hindi", "gold", "retro", "bollywood"],
    streamUrl: "https://azuracast.vibesounds.in:8010/radio.mp3",
    codec: "mp3",
    bitrate: 128,
    favicon: "https://onlineradiohub.com/wp-content/uploads/2023/07/hindi-gold-radio.jpg",
    description: "Golden-era Hindi film songs",
  },
  {
    slug: "aaj-tak-news-radio",
    name: "Aaj Tak News Radio",
    countryCode: "IN",
    language: "Hindi",
    tags: ["news", "hindi", "talk"],
    streamUrl: "https://feeds.intoday.in/aajtak/api/master.m3u8",
    codec: "hls",
    bitrate: 255,
    favicon: "https://onlineradiohub.com/wp-content/uploads/2023/06/aaj-tak-radio.jpg",
    homepage: "https://www.aajtak.in/",
    official: true,
    description: "24x7 Hindi news radio from Aaj Tak",
  },
  {
    slug: "bollywood-2010s",
    name: "Bollywood 2010's",
    countryCode: "IN",
    language: "Hindi",
    tags: ["bollywood", "2010s", "hindi"],
    streamUrl: "https://drive.uber.radio/uber/bollywood2010s/icecast.audio",
    codec: "mp3",
    bitrate: 128,
    description: "Bollywood hits from the 2010s",
  },
  {
    slug: "bollywood-2000s",
    name: "Bollywood 2000's Radio",
    countryCode: "IN",
    language: "Hindi",
    tags: ["bollywood", "2000s", "hindi"],
    streamUrl: "https://drive.uber.radio/uber/bollywood2000s/icecast.audio",
    codec: "mp3",
    bitrate: 128,
    description: "Bollywood favourites from the 2000s",
  },
  {
    slug: "mirchi-top-20",
    name: "Mirchi Top 20",
    countryCode: "IN",
    language: "Hindi",
    tags: ["bollywood", "top20", "charts", "hindi"],
    streamUrl: "https://drive.uber.radio/uber/bollywoodnow/icecast.audio",
    codec: "mp3",
    bitrate: 128,
    description: "Today's biggest Bollywood chart tracks",
  },
  {
    slug: "bollywood-love-radio",
    name: "Bollywood Love Radio",
    countryCode: "IN",
    language: "Hindi",
    tags: ["bollywood", "love", "romantic", "hindi"],
    streamUrl: "https://drive.uber.radio/uber/bollywoodlove/icecast.audio",
    codec: "mp3",
    bitrate: 128,
    description: "Romantic Bollywood songs all day",
  },
  {
    slug: "radio-udaan",
    name: "Radio Udaan",
    countryCode: "IN",
    state: "Delhi",
    language: "Hindi",
    tags: ["delhi", "community", "bollywood", "hindi", "culture"],
    streamUrl: "https://stream.radioudaan.com/listen/radio_udaan/radio.mp3",
    codec: "mp3",
    bitrate: 256,
    favicon: "https://radioudaan.com/wp-content/uploads/2026/09/logo.png",
    homepage: "https://www.radioudaan.com/",
    description: "Delhi's community radio for inclusion",
  },
  {
    slug: "radio-gaana",
    name: "Radio Gaana",
    countryCode: "IN",
    language: "Hindi",
    tags: ["90s", "retro", "romantic", "hindi"],
    streamUrl: "https://sp14.instainternet.com/8044/stream",
    codec: "aac+",
    bitrate: 96,
    favicon: "https://onlineradiohub.com/wp-content/uploads/2023/07/radio-gaana.jpg",
    description: "90s and retro Hindi film music",
  },
  {
    slug: "diverse-fm",
    name: "Diverse FM",
    countryCode: "IN",
    language: "Hindi",
    tags: ["diverse", "hits", "indie", "hindi"],
    streamUrl: "https://carol.epichosts.co.uk:8570/;",
    codec: "aac+",
    bitrate: 64,
    favicon: "https://onlineradiohub.com/wp-content/uploads/2023/05/diverse-fm-hindi.jpg",
    description: "Varied Hindi music, old and new",
  },
  {
    slug: "radio-24",
    name: "Radio 24",
    countryCode: "IN",
    state: "Maharashtra",
    language: "Hindi, English",
    tags: ["bollywood", "hits", "hindi", "english"],
    streamUrl: "https://s7.everestcast.com:1155/stream",
    codec: "mp3",
    bitrate: 128,
    homepage: "https://radio24.in/",
    description: "Bollywood and international hits",
  },
  {
    slug: "tune-india-radio",
    name: "Tune India Radio",
    countryCode: "IN",
    language: "Hindi",
    tags: ["bollywood", "hindi", "hits"],
    streamUrl: "https://s2.radio.co/se5e166e2f/listen",
    codec: "aac",
    bitrate: 96,
    favicon: "https://onlineradiohub.com/wp-content/uploads/2023/07/tune-india-radio.jpg",
    description: "Hindi film songs around the clock",
  },
  {
    slug: "suryan-fm-chennai",
    name: "Suryan FM 93.5 Chennai",
    countryCode: "IN",
    state: "Tamil Nadu",
    language: "Tamil",
    tags: ["tamil", "chennai", "kollywood", "hits"],
    streamUrl: "https://listen.openstream.co/6714/audio",
    codec: "mp3",
    bitrate: 24,
    description: "Tamil film music from Chennai",
  },
  {
    slug: "radio-digital-malayali",
    name: "Radio Digital Malayali",
    countryCode: "IN",
    state: "Kerala",
    language: "Malayalam",
    tags: ["malayalam", "kerala", "kollywood", "hits"],
    streamUrl: "https://radio.digitalmalayali.in/listen/stream/radio.mp3",
    codec: "mp3",
    bitrate: 128,
    favicon: "https://onlineradiohub.com/wp-content/uploads/2023/07/radio-digital-malayali.jpg",
    description: "Malayalam film songs and hits",
  },
  {
    slug: "ap9fm",
    name: "AP 9 FM",
    countryCode: "IN",
    state: "Andhra Pradesh",
    language: "Telugu",
    tags: ["telugu", "hits", "andhra"],
    streamUrl: "https://stream.ap9fm.in/radio/8000/radio.mp3",
    codec: "mp3",
    bitrate: 128,
    description: "Telugu music and talk",
  },
  {
    slug: "radio-90-5-fm",
    name: "Radio 90.5 FM",
    countryCode: "IN",
    language: "Hindi",
    tags: ["hindi", "music", "hits"],
    streamUrl: "https://ice42.securenetsystems.net/CR90",
    codec: "aac+",
    bitrate: 32,
    favicon: "https://onlineradiohub.com/wp-content/uploads/2023/07/radio-90-5.jpg",
    description: "Hindi music and hits",
  },
  {
    slug: "nostalgic-bollywood-90s",
    name: "Nostalgic Bollywood 90s",
    countryCode: "IN",
    language: "Hindi",
    tags: ["bollywood", "90s", "hindi", "nostalgia"],
    streamUrl: "https://www.desizoneradio.com/relay3",
    codec: "mp3",
    bitrate: 128,
    description: "90s Bollywood nostalgia",
  },
  {
    slug: "desi-hits-2000s",
    name: "Desi Hits 2000s",
    countryCode: "IN",
    language: "Hindi",
    tags: ["bollywood", "2000s", "hindi"],
    streamUrl: "https://www.desizoneradio.com/relay2",
    codec: "mp3",
    bitrate: 128,
    description: "Desi hits from the 2000s",
  },
  {
    slug: "news-radio-india",
    name: "News Radio India",
    countryCode: "IN",
    state: "Karnataka",
    language: "English, Hindi",
    tags: ["news", "india", "talk"],
    streamUrl: "https://a2.asurahosting.com:8160/radio.mp3",
    codec: "mp3",
    bitrate: 192,
    description: "Indian news and current affairs radio",
  },
  {
    slug: "radio-hotstar",
    name: "Radio Hotstar",
    countryCode: "IN",
    language: "Hindi",
    tags: ["90s", "love", "hindi", "bollywood"],
    streamUrl: "https://leo.streamerr.co/8004/stream",
    codec: "mp3",
    bitrate: 128,
    favicon: "https://onlineradiohub.com/wp-content/uploads/2023/07/radio-hotstar.jpg",
    description: "90s Bollywood and love songs",
  },
  {
    slug: "radio-gyansthali",
    name: "Radio Gyansthali 89.6 FM",
    countryCode: "IN",
    state: "Uttar Pradesh",
    language: "Hindi",
    tags: ["community", "bollywood", "hindi", "education"],
    streamUrl: "https://streamasiacdn.atc-labs.com/gyansthali.aac",
    codec: "aac",
    bitrate: 128,
    description: "Community radio from Uttar Pradesh",
  },
  {
    slug: "radio-khushbu",
    name: "Radio Khushbu",
    countryCode: "IN",
    language: "Bengali, Hindi",
    tags: ["bengali", "hindi", "bollywood", "retro"],
    streamUrl: "https://radio.pblab.in/radiokhushbu",
    codec: "aac",
    bitrate: 20,
    favicon: "https://onlineradiohub.com/wp-content/uploads/2023/07/radio-khushbu.jpg",
    description: "Bengali and Hindi film songs",
  },
  {
    slug: "pew-hits-desi",
    name: "Pew Hits Desi",
    countryCode: "IN",
    state: "Maharashtra",
    language: "Hindi",
    tags: ["bollywood", "desi", "hits"],
    streamUrl: "https://pewhits.duckdns.org/stream/pewhitsdesi",
    codec: "mp3",
    bitrate: 128,
    description: "Desi and Bollywood hits",
  },
  {
    slug: "aivox",
    name: "Aivox Radio",
    countryCode: "IN",
    state: "Delhi",
    language: "Hindi, English",
    tags: ["bollywood", "indie", "delhi", "hits"],
    streamUrl: "https://usa14.fastcast4u.com/proxy/aivox?mp=/1",
    codec: "mp3",
    bitrate: 96,
    favicon: "https://onlineradiohub.com/wp-content/uploads/2023/07/aivox.jpg",
    description: "Independent Hindi and English music",
  },
  {
    slug: "hot-now-bangla",
    name: "Hot Now Bangla",
    countryCode: "IN",
    state: "West Bengal",
    language: "Bengali",
    tags: ["bangla", "bengali", "hits"],
    streamUrl: "https://stream.radiotreetal.com/listen",
    codec: "mp3",
    bitrate: 48,
    description: "Bangla hits and modern Bengali songs",
  },
  {
    slug: "radio-shyamlatal",
    name: "Radio Shyamlatal",
    countryCode: "IN",
    state: "Uttarakhand",
    language: "Hindi",
    tags: ["hindi", "bollywood", "uttarakhand"],
    streamUrl: "https://stream.hamropatro.com/8389",
    codec: "mp3",
    bitrate: 128,
    description: "Hindi film music from Uttarakhand",
  },
  {
    slug: "ar-radio",
    name: "AR Radio",
    countryCode: "IN",
    state: "Kerala",
    language: "Malayalam, Tamil, Hindi",
    tags: ["hits", "jazz", "pop", "smooth"],
    streamUrl: "https://free.rcast.net/200660",
    codec: "mp3",
    bitrate: 32,
    favicon: "https://onlineradiohub.com/wp-content/uploads/2023/07/ar-radio.jpg",
    description: "Smooth hits, jazz and pop",
  },
];

/** Order of the Popular Stations shelf (all verified above). */
export const POPULAR_SLUGS: string[] = [
  "club-mirchi",
  "radio-mirchi-chennai",
  "radio-city-chennai",
  "hindi-gold-radio",
  "bollywood-2010s",
  "mirchi-top-20",
  "radio-udaan",
  "radio-gaana",
  "aaj-tak-news-radio",
  "tune-india-radio",
  "radio-24",
  "bollywood-2000s",
  "bollywood-love-radio",
  "diverse-fm",
  "suryan-fm-chennai",
  "radio-digital-malayali",
  "ap9fm",
  "radio-90-5-fm",
  "nostalgic-bollywood-90s",
  "desi-hits-2000s",
  "news-radio-india",
  "radio-hotstar",
  "radio-gyansthali",
  "radio-khushbu",
  "pew-hits-desi",
  "aivox",
  "hot-now-bangla",
  "radio-shyamlatal",
  "ar-radio",
];

/** Verified Indian fallback order for Trending when Radio Browser is down. */
export const TRENDING_FALLBACK_SLUGS: string[] = [
  "radio-mirchi-chennai",
  "radio-city-chennai",
  "hindi-gold-radio",
  "bollywood-2010s",
  "club-mirchi",
  "aaj-tak-news-radio",
  "radio-udaan",
  "radio-gaana",
  "radio-24",
  "tune-india-radio",
  "ap9fm",
  "radio-digital-malayali",
];

// ─── All India Radio (Akashvani) ─────────────────────────────────────────────
// Official stream URLs published in the Akashvani station directory. CloudFront
// entries have no CORS header and are played through /api/radio/stream; the
// wavespb and bitgravity hosts already send ACAO *.

interface AirSeed {
  key: string;
  name: string;
  state: string;
  language: string;
  url: string;
}

const AIR_SEEDS: AirSeed[] = [
  { key: "live-news-24x7", name: "Live News 24x7", state: "NATIONAL", language: "Hindi, English", url: "https://d3r9rhourdc02u.cloudfront.net/assets/radio/airdelhi01/air001_Auto.m3u8" },
  { key: "vividh-bharati", name: "Vividh Bharati", state: "NATIONAL", language: "Hindi", url: "https://radio.wavespb.com/live/146ed6ec6dea5a24/146ed6ec6dea5a24.m3u8" },
  { key: "raagam", name: "Raagam", state: "NATIONAL", language: "Hindi, Tamil, Telugu, Malayalam", url: "https://d3r9rhourdc02u.cloudfront.net/assets/radio/airbang04/air036_Auto.m3u8" },
  { key: "fm-gold-delhi", name: "FM Gold Delhi", state: "DELHI", language: "Hindi", url: "https://d3r9rhourdc02u.cloudfront.net/assets/radio/airdelhi03/air003_Auto.m3u8" },
  { key: "fm-rainbow-delhi", name: "FM Rainbow Delhi", state: "DELHI", language: "Hindi", url: "https://d3r9rhourdc02u.cloudfront.net/assets/radio/airdelhi02/air002_Auto.m3u8" },
  { key: "indraprastha", name: "Indraprastha", state: "DELHI", language: "Hindi", url: "https://d3r9rhourdc02u.cloudfront.net/assets/radio/airdelhi06/air006_Auto.m3u8" },
  { key: "vbs-delhi", name: "VBS Delhi", state: "DELHI", language: "Hindi", url: "https://d3r9rhourdc02u.cloudfront.net/assets/radio/airdelhi04/air004_Auto.m3u8" },
  { key: "mumbai-asmita", name: "Akashvani Marathi Mumbai Asmita", state: "MAHARASHTRA", language: "Marathi, Hindi, English", url: "https://d3r9rhourdc02u.cloudfront.net/assets/radio/airmum04/air052_Auto.m3u8" },
  { key: "pune", name: "Akashvani Pune", state: "MAHARASHTRA", language: "Marathi, Hindi, English", url: "https://radio.wavespb.com/live/39d650ca0476a1fe/39d650ca0476a1fe.m3u8" },
  { key: "fm-gold-chennai", name: "FM Gold Chennai", state: "TAMIL NADU", language: "Tamil, English", url: "https://radio.wavespb.com/live/84ad819b3f45dc08/84ad819b3f45dc08.m3u8" },
  { key: "kolkata-geetanjali", name: "Akashvani Kolkata Geetanjali", state: "WEST BENGAL", language: "Bengali", url: "https://d3r9rhourdc02u.cloudfront.net/assets/radio/airkol01/air065_Auto.m3u8" },
  { key: "kolkata-sanchayita", name: "Akashvani Kolkata Sanchayita", state: "WEST BENGAL", language: "Bengali", url: "https://d3r9rhourdc02u.cloudfront.net/assets/radio/airkol02/air066_Auto.m3u8" },
  { key: "akashvani-karnataka", name: "Akashvani Karnataka", state: "KARNATAKA", language: "Kannada, Hindi, English", url: "https://d3r9rhourdc02u.cloudfront.net/assets/radio/airbang01/air033_Auto.m3u8" },
  { key: "rainbow-kannada", name: "Rainbow Kannada Kaamanbilu", state: "KARNATAKA", language: "Kannada, Hindi, English", url: "https://d3r9rhourdc02u.cloudfront.net/assets/radio/airbang02/air034_Auto.m3u8" },
  { key: "vb-kannada", name: "VB Kannada", state: "KARNATAKA", language: "Kannada, Hindi, English", url: "https://d3r9rhourdc02u.cloudfront.net/assets/radio/airbang03/air035_Auto.m3u8" },
  { key: "fm-rainbow-hyderabad", name: "FM Rainbow Hyderabad", state: "TELANGANA", language: "Telugu, Urdu, Hindi", url: "https://radio.wavespb.com/live/3a02c5c035815bb9/3a02c5c035815bb9.m3u8" },
  { key: "fm-rainbow-vijayawada", name: "FM Rainbow Vijayawada", state: "ANDHRA PRADESH", language: "Telugu", url: "https://radio.wavespb.com/live/bad174fd7eac38d0/bad174fd7eac38d0.m3u8" },
  { key: "vb-malayalam", name: "VB Malayalam", state: "KERALA", language: "Malayalam, English", url: "https://radio.wavespb.com/live/ad3a8436a329e2d6/ad3a8436a329e2d6.m3u8" },
  { key: "akashvani-kerala", name: "Akashvani Kerala", state: "KERALA", language: "Malayalam, English", url: "https://radio.wavespb.com/live/6ff13de7ea9b53d7/6ff13de7ea9b53d7.m3u8" },
  { key: "fm-rainbow-kochi", name: "FM Rainbow Kochi", state: "KERALA", language: "Malayalam, English", url: "https://radio.wavespb.com/live/7df6f2a8c3c4d33b/7df6f2a8c3c4d33b.m3u8" },
  { key: "akashwani-gujarati", name: "Akashwani Gujarati", state: "GUJARAT", language: "Gujarati, Hindi", url: "https://radio.wavespb.com/live/8a1bb2ca9d2a6741/8a1bb2ca9d2a6741.m3u8" },
  { key: "vbs-ahmedabad", name: "VBS Ahmedabad", state: "GUJARAT", language: "Gujarati, Hindi", url: "https://radio.wavespb.com/live/983903b6acb669f3/983903b6acb669f3.m3u8" },
  { key: "akashvani-jaipur", name: "Akashvani Jaipur", state: "RAJASTHAN", language: "Rajasthani, Hindi", url: "https://radio.wavespb.com/live/ad081b4086797344/ad081b4086797344.m3u8" },
  { key: "akashvani-lucknow", name: "Akashvani Lucknow", state: "UTTAR PRADESH", language: "Hindi, Urdu", url: "https://radio.wavespb.com/live/75c01e54cb46ad29/75c01e54cb46ad29.m3u8" },
  { key: "akashvani-varanasi", name: "Akashvani Varanasi", state: "UTTAR PRADESH", language: "Hindi, Bhojpuri", url: "https://radio.wavespb.com/live/43290b0b741fd08f/43290b0b741fd08f.m3u8" },
  { key: "fm-rainbow-jalandhar", name: "FM Rainbow Jalandhar", state: "PUNJAB", language: "Punjabi, Hindi", url: "https://radio.wavespb.com/live/027744169f5fad66/027744169f5fad66.m3u8" },
  { key: "akashvani-chandigarh", name: "Akashvani Chandigarh", state: "CHANDIGARH", language: "Punjabi, Hindi, English", url: "https://radio.wavespb.com/live/db4a912ff7882d9d/db4a912ff7882d9d.m3u8" },
  { key: "akashvani-cuttack", name: "Akashvani Cuttack", state: "ODISHA", language: "Odia, Hindi", url: "https://radio.wavespb.com/live/fbcc67ea837b6ea7/fbcc67ea837b6ea7.m3u8" },
  { key: "akashvani-guwahati", name: "Akashvani Guwahati Mahabahu", state: "ASSAM", language: "Assamese, Hindi, English", url: "https://radio.wavespb.com/live/d1712a1355f27abb/d1712a1355f27abb.m3u8" },
  { key: "akashvani-ranchi", name: "Akashvani Ranchi", state: "JHARKHAND", language: "Nagpuri, Hindi", url: "https://radio.wavespb.com/live/66b77f1dfee894bc/66b77f1dfee894bc.m3u8" },
  { key: "akashvani-dehradun", name: "Akashvani Dehradun", state: "UTTARAKHAND", language: "Garhwali, Hindi", url: "https://radio.wavespb.com/live/355939733d28e2e7/355939733d28e2e7.m3u8" },
  { key: "akashvani-shimla", name: "Akashvani Shimla", state: "HIMACHAL PRADESH", language: "Pahari, Hindi", url: "https://radio.wavespb.com/live/0b6f48bb61b49957/0b6f48bb61b49957.m3u8" },
  { key: "akashvani-jammu", name: "Akashvani Jammu", state: "JAMMU & KASHMIR", language: "Dogri, Hindi, Urdu", url: "https://radio.wavespb.com/live/42c7dca503e95fec/42c7dca503e95fec.m3u8" },
  { key: "akashvani-srinagar", name: "Akashvani Srinagar", state: "JAMMU & KASHMIR", language: "Dogri, Hindi, Urdu", url: "https://radio.wavespb.com/live/01e2be674a0543a6/01e2be674a0543a6.m3u8" },
  { key: "akashvani-shillong", name: "Akashvani Shillong", state: "MEGHALAYA", language: "Khasi, Hindi, English", url: "https://radio.wavespb.com/live/8d920d17847ba75e/8d920d17847ba75e.m3u8" },
  { key: "akashvani-imphal", name: "Akashvani Imphal Kangla", state: "MANIPUR", language: "Manipuri, Hindi", url: "https://radio.wavespb.com/live/8fcf63e1a8d9016b/8fcf63e1a8d9016b.m3u8" },
  { key: "akashvani-aizawl", name: "Akashvani Aizawl", state: "MIZORAM", language: "Mizo, Hindi, English", url: "https://radio.wavespb.com/live/6893614bef61d497/6893614bef61d497.m3u8" },
  { key: "akashvani-kohima", name: "Akashvani Kohima", state: "NAGALAND", language: "Nagamese, Hindi, English", url: "https://radio.wavespb.com/live/f5861f9687811aae/f5861f9687811aae.m3u8" },
  { key: "akashvani-agartala", name: "Akashvani Agartala", state: "TRIPURA", language: "Bengali, Kokborok, Hindi, English", url: "https://radio.wavespb.com/live/8e8696f98500ad60/8e8696f98500ad60.m3u8" },
  { key: "akashvani-itanagar", name: "Akashvani Itanagar", state: "ARUNACHAL PRADESH", language: "Hindi, English", url: "https://radio.wavespb.com/live/098c57a7f382c0d4/098c57a7f382c0d4.m3u8" },
  { key: "akashvani-gangtok", name: "Akashvani Gangtok", state: "SIKKIM", language: "Nepali, Hindi", url: "https://radio.wavespb.com/live/a2fa73a479445b3d/a2fa73a479445b3d.m3u8" },
  { key: "akashvani-port-blair", name: "Akashvani Sri Vijaya Puram (Port Blair)", state: "ANDAMAN NICOBAR", language: "Hindi, English, Nicobarese", url: "https://radio.wavespb.com/live/dc9ff2a05098df5b/dc9ff2a05098df5b.m3u8" },
];

function seedToStation(seed: CuratedSeed): RadioStation {
  return {
    id: `curated:${seed.slug}`,
    name: seed.name,
    countryCode: seed.countryCode,
    state: canonicalizeState(seed.state),
    languages: parseLanguages(seed.language),
    tags: seed.tags,
    streamUrl: seed.streamUrl,
    codec: seed.codec,
    bitrate: seed.bitrate,
    favicon: seed.favicon ?? null,
    homepage: seed.homepage ?? null,
    source: "curated",
    curated: true,
    official: seed.official ?? false,
    description: seed.description,
  };
}

export const POPULAR_STATIONS: RadioStation[] = POPULAR_SLUGS.map((slug) =>
  seedToStation(POPULAR_SEEDS.find((s) => s.slug === slug)!),
).filter(Boolean);

export const AIR_STATIONS: RadioStation[] = AIR_SEEDS.map((seed) => ({
  id: `curated:air-${seed.key}`,
  name: seed.name,
  countryCode: "IN",
  state: canonicalizeState(seed.state),
  languages: parseLanguages(seed.language),
  tags: ["air", "akashvani", "all india radio", "prasar bharati"],
  streamUrl: seed.url,
  codec: "hls",
  bitrate: 0,
  favicon: null,
  homepage: "https://prasarbharati.gov.in/",
  source: "curated",
  curated: true,
  official: true,
  isAir: true,
  description: seed.state === "NATIONAL" ? "National Akashvani service" : `Akashvani ${canonicalizeState(seed.state) || seed.state}`,
}));

const TRENDING_FALLBACK_SET = new Set(TRENDING_FALLBACK_SLUGS);

export const TRENDING_FALLBACK_STATIONS: RadioStation[] = TRENDING_FALLBACK_SLUGS.map((slug) =>
  POPULAR_STATIONS.find((s) => s.id === `curated:${slug}`),
).filter((s): s is RadioStation => Boolean(s));

void TRENDING_FALLBACK_SET;

export const CURATED_STATIONS: RadioStation[] = [...POPULAR_STATIONS, ...AIR_STATIONS];

const CURATED_BY_ID = new Map(CURATED_STATIONS.map((s) => [s.id, s]));

export function getCuratedStation(id: string): RadioStation | null {
  return CURATED_BY_ID.get(id) || null;
}

/** Host+path identity used to drop Radio Browser duplicates of curated rows. */
export function streamKey(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname.toLowerCase()}${parsed.pathname.replace(/\/+$/, "").toLowerCase()}`;
  } catch {
    return url.trim().toLowerCase();
  }
}

export function stationIdentityKey(station: Pick<RadioStation, "streamUrl" | "name" | "state">): string {
  return streamKey(station.streamUrl);
}
