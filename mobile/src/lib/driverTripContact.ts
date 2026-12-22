/**
 * driverTripContact.ts — call / WhatsApp / maps helpers for the driver app (DRIVER-001).
 */
import { Alert, Linking, Platform } from 'react-native'

type TripContact = {
  trip_type: 'pickup' | 'drop'
  reg_number: string
  customer_name: string | null
  customer_phone: string | null
  address: string | null
  gps_lat: number | null
  gps_lng: number | null
}

export function callCustomer(phone: string | null | undefined): void {
  const clean = String(phone ?? '').replace(/\D/g, '')
  if (!clean) {
    Alert.alert('No phone number', 'This trip has no customer phone number.')
    return
  }
  void Linking.openURL(`tel:${clean}`)
}

export function whatsAppCustomer(trip: TripContact, driverName?: string | null): void {
  const clean = String(trip.customer_phone ?? '').replace(/\D/g, '').slice(-10)
  if (!clean) {
    Alert.alert('No phone number', 'This trip has no customer phone number.')
    return
  }
  const who = driverName ? `${driverName}, your driver` : 'your driver'
  const job = trip.trip_type === 'pickup' ? 'pick up' : 'deliver'
  const msg = `Hi ${trip.customer_name || 'Sir/Madam'},\nThis is ${who} from the service centre. I will ${job} your vehicle ${trip.reg_number} shortly.`
  void Linking.openURL(`https://wa.me/91${clean}?text=${encodeURIComponent(msg)}`)
}

/** GPS pin inside the address text: [GPS: lat, lng] tag or a maps link with coordinates. */
export function addressGps(address: string | null | undefined): { lat: number; lng: number } | null {
  const text = String(address ?? '')
  const m =
    text.match(/\[GPS:\s*(-?\d{1,3}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)/i) ??
    text.match(/(?:[?&]q=|[?&]query=|@|destination=|geo:)(-?\d{1,3}\.\d+),(-?\d{1,3}\.\d+)/)
  if (!m) return null
  const lat = Number(m[1])
  const lng = Number(m[2])
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null
}

/** Open navigation: exact GPS if known, else a maps link inside the address, else the address text. */
export function openTripNavigation(trip: Pick<TripContact, 'address' | 'gps_lat' | 'gps_lng'>): void {
  const pin = trip.gps_lat !== null && trip.gps_lng !== null
    ? { lat: trip.gps_lat, lng: trip.gps_lng }
    : addressGps(trip.address)
  if (pin) {
    const ll = `${pin.lat},${pin.lng}`
    const url = Platform.select({
      ios: `maps:0,0?q=${ll}`,
      android: `geo:${ll}?q=${ll}`,
      default: `https://www.google.com/maps/search/?api=1&query=${ll}`,
    })
    void Linking.openURL(url || `https://www.google.com/maps/search/?api=1&query=${ll}`)
    return
  }
  const address = trip.address ?? ''
  if (!address.trim()) {
    Alert.alert('No address', 'Customer address is not specified for this trip.')
    return
  }
  const urlMatch = address.match(/(https:\/\/(?:maps\.google\.com|www\.google\.com\/maps|maps\.app\.goo\.gl)\S*)/i)
  if (urlMatch) {
    void Linking.openURL(urlMatch[1]!)
    return
  }
  const clean = address.replace(/\[GPS:[^\]]+\]/g, '').trim()
  const query = encodeURIComponent(clean || address)
  const url = Platform.select({
    ios: `maps:0,0?q=${query}`,
    android: `geo:0,0?q=${query}`,
    default: `https://www.google.com/maps/search/?api=1&query=${query}`,
  })
  void Linking.openURL(url || `https://www.google.com/maps/search/?api=1&query=${query}`)
}

/** Address without the embedded [GPS:…] tag / maps link, for display. */
export function displayAddress(address: string | null | undefined): string {
  return String(address ?? '')
    .replace(/\[GPS:[^\]]+\]/g, '')
    .replace(/https:\/\/\S+/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

/** "11 Dec, 10:30 am" in IST, or null. */
export function formatTripTime(iso: string | null | undefined): string | null {
  if (!iso) return null
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return null
  return new Date(t).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  })
}
