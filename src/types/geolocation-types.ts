// The main process's answer when the web-content geolocation shim asks for an
// approximate (IP-based) position.
export type IpGeolocationResult =
  | { status: 'ok'; latitude: number; longitude: number }
  // The page's origin holds no location permission right now.
  | { status: 'denied' }
  // No lookup service gave a position.
  | { status: 'unavailable' };
