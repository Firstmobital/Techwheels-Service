// Run: npx tsx scripts/vehicle-model-fuel.harness.ts
import { resolveModelFuel } from '../src/lib/vehicleModelFuel'

let fail = 0
function check(name: string, got: { model: string | null; fuel: string | null }, model: string | null, fuel: string | null) {
  const ok = got.model === model && got.fuel === fuel
  if (!ok) fail += 1
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`, ok ? '' : got)
}
const rec = (product_line: string | null, powertrain_type: string | null, model: string | null = null) => [{ model, product_line, powertrain_type }]

check('EV', resolveModelFuel('Tiago EV', rec('Tiago EV LR XZ+', 'EV')), 'Tiago EV', 'EV')
check('service record beats "Petrol" in the name', resolveModelFuel('Nexon Petrol', rec('Nexon Creative + CNG', 'CNG')), 'Nexon', 'CNG')
check('unknown powertrain uses the variant', resolveModelFuel('Nexon Petrol', rec('Nexon Pure + 1.2', 'UNKNOWN')), 'Nexon', 'Petrol')
check('1.2P variant', resolveModelFuel('Altroz', rec('Altroz XZA+S LUX 1.2P', 'UNKNOWN')), 'Altroz', 'Petrol')
check('no record uses the name', resolveModelFuel('Harrier Diesel', []), 'Harrier', 'Diesel')
check('no record: "Petrol" is not trusted', resolveModelFuel('Nexon Petrol', []), 'Nexon', null)
check('fuel not known', resolveModelFuel('Punch', rec('Punch2.0 Pure+', 'UNKNOWN')), 'Punch', null)
check('no reception entry', resolveModelFuel(null, rec('Safari XZ', 'DIESEL', 'Safari')), 'Safari', 'Diesel')
check('nothing', resolveModelFuel(null, []), null, null)
if (fail) process.exit(1)
