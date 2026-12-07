import { DEFAULT_SETUP } from './domain.mjs';

export const SANDBOX_DATE = '2026-06-15';

const stops = [
  ['Fernhill Pantry',      1.3185, 103.8134, 2,   'small',  '08:45', '10:45', 'west'],
  ['Juniper Corner',      1.2947, 103.7887, 3,   'small',  '09:15', '11:30', 'west'],
  ['Tern Market Hall',    1.2809, 103.8422, 5,   'medium', '10:00', '12:15', 'west'],
  ['Moonstone Grocer',    1.3002, 103.8562, 2,   'small',  '10:45', '12:30', 'east'],
  ['Copperleaf Kitchen',  1.3265, 103.8907, 4,   'medium', '11:00', '13:00', 'east'],
  ['Alder Quay Stores',   1.3052, 103.9067, 7,   'large',  '11:45', '14:00', 'east'],
  ['Sunbird Food Studio', 1.3785, 103.8487, 1.5, 'small',  '12:00', '14:30', 'west'],
  ['Cinder Grove Mart',   1.3617, 103.7493, 8,   'large',  '13:15', '15:15', 'west'],
  ['Fable Orchard',       1.3343, 103.7441, 3.5, 'medium', '13:30', '15:30', 'west'],
  ['Bramble Bay Foods',   1.3581, 103.9339, 4,   'medium', '14:00', '16:00', 'east'],
  ['Larkspur Larder',     1.3749, 103.8945, 6,   'large',  '14:30', '16:30', 'east'],
  ['Silverpalm Bistro',   1.2899, 103.8164, 2,   'small',  '15:00', '17:15', 'west'],
];

const fleet = [
  ['Mira Vale',   'small',  4,  '08:00', '16:30', null],
  ['Theo Brook',  'medium', 8,  '08:15', '17:00', 15],
  ['Sana Wren',   'large',  16, '08:00', '17:30', null],
  ['Evan Moss',   'medium', 10, '09:00', '18:00', null],
  ['Rhea Flint',  'large',  18, '09:30', '18:30', 30],
];

export function createSandboxData() {
  return {
    date: SANDBOX_DATE,
    depot: { id: 'harborline', name: 'Harborline Provisions', latitude: 1.3217, longitude: 103.7909 },
    warehouses: [
      { id: 'west', name: 'Harborline West Warehouse', latitude: 1.3231, longitude: 103.7558 },
      { id: 'east', name: 'Harborline East Warehouse', latitude: 1.3395, longitude: 103.9263 },
    ],
    drivers: fleet.map(([name, vehicleClass, capacityPallets, shiftStart, shiftEnd, loadingMinutes], index) => ({
      id: `driver-${index + 1}`, name, vehicleClass, capacityPallets, shiftStart, shiftEnd, loadingMinutes, onDuty: true,
    })),
    jobs: stops.map(([name, latitude, longitude, pallets, minVehicleClass, windowStart, windowEnd, warehouseId], index) => ({
      id: `stop-${String(index + 1).padStart(2, '0')}`, name, date: SANDBOX_DATE, latitude, longitude,
      pallets, minVehicleClass, windowStart, windowEnd, warehouseId,
      assignedDriverId: null, driverPinned: false, lockedStartSeconds: null, lockedSequence: null,
    })),
    setup: structuredClone(DEFAULT_SETUP),
  };
}
