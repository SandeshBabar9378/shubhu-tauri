/**
 * Offline downloads are enabled on every viewport. Songs are fetched through
 * the server relay in /api/download and stored on the device in IndexedDB.
 */
export const DOWNLOADS_ENABLED = true;

/**
 * Download queue and player download controls. Kept as a separate flag so the
 * download system can be switched off without changing navigation.
 */
export const MOBILE_DOWNLOADS_ENABLED = true;

/**
 * Listening parties ("Jam"). The feature is entered only through the hidden
 * /jam route or the party dock; nothing in the normal navigation advertises it.
 * It needs a real ABLY_API_KEY on the server, so it also reports as off until
 * the server confirms it is configured.
 */
export const JAMS_ENABLED = true;
