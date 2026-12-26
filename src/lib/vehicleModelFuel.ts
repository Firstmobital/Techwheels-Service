// Model and fuel of a received car, for the car screen header.
// Fuel comes from the DMS service record. Reception's portal is not used (it says PV for EVs too), nor is
// "Petrol" in reception's model name: "Nexon Petrol" is picked for CNG and diesel Nexons as well.

export type ServiceVehicleRecord = { model: string | null; product_line: string | null; powertrain_type: string | null }
export type VehicleModelFuel = { model: string | null; fuel: string | null }

function fuelFromPowertrain(v: string | null | undefined): string | null {
  const p = String(v ?? '').trim().toUpperCase()
  if (p === 'EV') return 'EV'
  if (p === 'PETROL') return 'Petrol'
  if (p === 'DIESEL' || p === 'DIESAL') return 'Diesel'
  if (p === 'CNG') return 'CNG'
  return null
}

/** DMS variant, e.g. "Nexon Creative + PS DT CNG New", "Nexon (D) XM", "Sierra Accomplished 1.5D". */
function fuelFromVariant(v: string | null | undefined): string | null {
  const s = String(v ?? '')
  if (/\bCNG\b/i.test(s)) return 'CNG'
  if (/\bEV\b/i.test(s)) return 'EV'
  if (/\(D\)|\b1\.5D\b/i.test(s)) return 'Diesel'
  if (/\(P\)|\b1\.2P?\b/i.test(s)) return 'Petrol'
  return null
}

function fuelFromModelName(v: string | null | undefined): string | null {
  const m = /\b(EV|CNG|DIESEL)\b/i.exec(String(v ?? ''))
  return m ? (m[1].toUpperCase() === 'DIESEL' ? 'Diesel' : m[1].toUpperCase()) : null
}

export function resolveModelFuel(receivedModel: string | null | undefined, records: ServiceVehicleRecord[]): VehicleModelFuel {
  const rec = records.find((r) => fuelFromPowertrain(r.powertrain_type)) ?? records[0]
  const name = receivedModel?.trim() || rec?.model?.trim() || null
  return {
    // The fuel is shown on its own, so "Nexon Petrol" is shown as "Nexon". "Tiago EV" is the model's real name.
    model: name?.replace(/\s+(petrol|diesel|cng)$/i, '') ?? null,
    fuel: fuelFromPowertrain(rec?.powertrain_type) ?? fuelFromVariant(rec?.product_line) ?? fuelFromModelName(name),
  }
}
