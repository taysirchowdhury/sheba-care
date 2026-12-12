// Synthetic QA records only. No real provider identities, prescriptions, or market prices.
import type { Role, ReviewStatus } from './auth.ts';
import type { NewMedicine } from './stock.ts';
import type { DaySchedule } from './pickup-rules.ts';

export const DATASET = 'module12-demo-v1';
export const EMAIL_PREFIX = 'demo-m12-';
export interface DemoAccount {
  key: string; name: string; role: Role; status?: ReviewStatus;
  organization?: string; location?: string; registration?: string;
}
export const emailFor = (key: string) => EMAIL_PREFIX + key + '@example.test';
export const pharmacies = [
  { name: 'Lakeview', area: 'Dhanmondi', lead: 15, pattern: 'daily' },
  { name: 'Northpoint', area: 'Uttara', lead: 30, pattern: 'friday-off' },
  { name: 'Maple', area: 'Banani', lead: 45, pattern: 'split' },
  { name: 'Cedar', area: 'Mohakhali', lead: 30, pattern: 'daily' },
  { name: 'Riverside', area: 'Mirpur', lead: 60, pattern: 'friday-off' },
  { name: 'Parkside', area: 'Gulshan', lead: 20, pattern: 'split' },
  { name: 'Harbor', area: 'Bashundhara', lead: 30, pattern: 'closure' },
  { name: 'Eastgate', area: 'Badda', lead: 15, pattern: 'daily' },
  { name: 'Elm', area: 'Farmgate', lead: 30, pattern: 'no-pickup' },
  { name: 'Brook', area: 'Mohammadpur', lead: 30, pattern: 'pending' },
  { name: 'Orchid', area: 'Khilgaon', lead: 30, pattern: 'rejected' },
  { name: 'Willow', area: 'Tejgaon', lead: 30, pattern: 'suspended' },
].map((row, index) => ({
  ...row, key: 'pharmacy-' + String(index + 1).padStart(2,'0'),
  organization: 'Demo ' + row.name + ' Pharmacy',
  address: 'Fictional demo premises, ' + row.area + ', Dhaka',
  status: (['pending','rejected','suspended'].includes(row.pattern) ? row.pattern : 'approved') as ReviewStatus,
}));
export function weekFor(pattern: string): DaySchedule[] {
  return Array.from({ length: 7 }, (_, day) => {
    if (pattern === 'friday-off' && day === 5) return { day, open: null, pickup: [] };
    return { day, open: { start: '08:00', end: '22:00' }, pickup: pattern === 'split'
      ? [{ start: '09:00', end: '13:00' }, { start: '16:00', end: '21:00' }]
      : pattern === 'no-pickup' ? [] : [{ start: '09:00', end: '21:00' }] };
  });
}

const specialties = ['General Medicine','Cardiology','Dermatology','Pediatrics','Dentistry','Orthopedics',
  'Ophthalmology','ENT','Endocrinology','Neurology','Gynecology','Gastroenterology','General Medicine','Dermatology','Pediatrics','Cardiology'];
export const doctors = specialties.map((specialty, i) => {
  const area = pharmacies[i % 8].area;
  const number = String(i + 1).padStart(2,'0');
  return { key: 'doctor-' + number, name: 'Dr. Demo Physician ' + number, specialty, area,
    organization: 'Demo ' + area + ' Consultation Centre',
    location: area + ', Dhaka', address: 'Fictional demo clinic, ' + area + ', Dhaka',
    status: (i < 12 ? 'approved' : i < 14 ? 'pending' : i === 14 ? 'rejected' : 'suspended') as ReviewStatus,
    feeBDT: 500 + 100 * (i % 7), geocodeAreaQuery: area + ', Dhaka, Bangladesh',
    // Do not represent area centroids as verified clinic coordinates.
    coordinates: null, timeZone: 'Asia/Dhaka', capacityPerSlot: 1 + i % 2, slotMinutes: i % 2 === 0 ? 20 : 30,
    weeklyTemplate: [0,1,2,3,4,6].filter(d => d !== i % 7)
      .map(day => ({ day, windows: i % 3 === 0 ? [{ start: '10:00', end: '12:00' }, { start: '17:00', end: '20:00' }] : [{ start: '16:00', end: '20:00' }] })),
    exceptionTemplate: i % 4 === 0 ? [{ daysAfterSeed: 3, kind: 'closed', reason: 'Demo leave' }] : [],
  };
});
export const patients = [
  { key: 'patient-01', name: 'Demo Patient - Favorites', scenario: 'Catalog and favorites; empty cart' },
  { key: 'patient-02', name: 'Demo Patient - Ready Cart', scenario: 'Ready cart with multiple items' },
  { key: 'patient-03', name: 'Demo Patient - Orders', scenario: 'Three pending pickup orders' },
  { key: 'patient-04', name: 'Demo Patient - Changed Stock', scenario: 'Cart with insufficient stock and changed price' },
  { key: 'patient-05', name: 'Demo Patient - Separate Account', scenario: 'Separate pending order and favorites' },
];
export const accounts: DemoAccount[] = [
  { key: 'admin', name: 'Demo Catalog Administrator', role: 'admin' },
  ...patients.map(p => ({ ...p, role: 'patient' as const })),
  ...pharmacies.map(p => ({ key: p.key, name: 'Demo Operator ' + p.name, role: 'pharmacy' as const,
    status: p.status, organization: p.organization, location: p.address, registration: 'SC-DEMO-M12-' + p.key.toUpperCase() })),
  ...doctors.map(d => ({ key: d.key, name: d.name, role: 'doctor' as const,
    status: d.status, organization: d.organization, location: d.location, registration: 'SC-DEMO-M12-' + d.key.toUpperCase() })),
];

type Row = [string,string,string,string,string,string,number];
const original: Row[] = [
  ['Napa','Paracetamol','500 mg','Tablet','10 tablets per strip','tablet',135],
  ['Napa','Paracetamol','500 mg','Tablet','200 tablets per box','tablet',135],
  ['Napa Extend','Paracetamol','665 mg','Extended-release tablet','10 tablets per strip','tablet',250],
  ['Napa','Paracetamol','120 mg/5 ml','Syrup','60 ml bottle','bottle',3500],
  ['Ace','Paracetamol','500 mg','Tablet','10 tablets per strip','tablet',140],
  ['Seclo','Omeprazole','20 mg','Capsule','14 capsules per strip','capsule',600],
  ['Seclo','Omeprazole','40 mg','Capsule','10 capsules per strip','capsule',900],
  ['Fexo','Fexofenadine Hydrochloride','120 mg','Tablet','10 tablets per strip','tablet',850],
  ['Monas','Montelukast','10 mg','Tablet','14 tablets per strip','tablet',1500],
  ['Amdocal','Amlodipine','5 mg','Tablet','10 tablets per strip','tablet',500],
  ['Moxacil','Amoxicillin','500 mg','Capsule','12 capsules per strip','capsule',1100],
  ['Moxacil','Amoxicillin','125 mg/5 ml','Powder for suspension','100 ml bottle','bottle',8500],
];
// Fictional branded catalog examples, for testing names/forms/strengths and pack identity only.
const variants: Row[] = [
 ['Demo Paracare','Paracetamol','500 mg','Tablet','10 tablets per strip','tablet',120],
 ['Demo Paracare','Paracetamol','650 mg','Tablet','10 tablets per strip','tablet',210],
 ['Demo Allerfree','Cetirizine','10 mg','Tablet','10 tablets per strip','tablet',300],
 ['Demo Allerfree','Cetirizine','5 mg/5 ml','Syrup','60 ml bottle','bottle',4500],
 ['Demo Histaclear','Loratadine','10 mg','Tablet','10 tablets per strip','tablet',450],
 ['Demo Gastracare','Omeprazole','20 mg','Capsule','10 capsules per strip','capsule',550],
 ['Demo Gastracare','Omeprazole','40 mg','Capsule','10 capsules per strip','capsule',900],
 ['Demo Acidguard','Pantoprazole','20 mg','Tablet','10 tablets per strip','tablet',650],
 ['Demo Acidguard','Pantoprazole','40 mg','Tablet','10 tablets per strip','tablet',950],
 ['Demo Cardion','Amlodipine','5 mg','Tablet','10 tablets per strip','tablet',480],
 ['Demo Cardion','Amlodipine','10 mg','Tablet','10 tablets per strip','tablet',750],
 ['Demo Glucare','Metformin','500 mg','Tablet','10 tablets per strip','tablet',450],
 ['Demo Glucare','Metformin','850 mg','Tablet','10 tablets per strip','tablet',650],
 ['Demo Electrolyte','Oral rehydration salts','Demo formulation','Powder','1 sachet','sachet',600],
 ['Demo Vitac','Ascorbic acid','250 mg','Tablet','10 tablets per strip','tablet',550],
 ['Demo Vitac','Ascorbic acid','500 mg','Tablet','10 tablets per strip','tablet',800],
 ['Demo Dermacare','Clotrimazole','1%','Cream','10 g tube','tube',6500],
 ['Demo Skinsoft','Zinc oxide','10%','Cream','20 g tube','tube',7800],
 ['Demo Nasalclear','Sodium chloride','0.65%','Nasal spray','15 ml bottle','bottle',9000],
 ['Demo Eyeclear','Carboxymethylcellulose','0.5%','Eye drops','10 ml bottle','bottle',12500],
 ['Demo Calcare','Calcium carbonate','500 mg','Tablet','10 tablets per strip','tablet',600],
 ['Demo Ferocare','Ferrous sulfate','200 mg','Tablet','10 tablets per strip','tablet',450],
 ['Demo Multi','Multivitamin','Demo formulation','Tablet','10 tablets per strip','tablet',850],
 ['Demo Zinc','Zinc sulfate','20 mg','Tablet','10 tablets per strip','tablet',350],
];
const expanded = variants.flatMap(row => [row, [row[0],row[1],row[2],row[3],
  row[5] === 'tablet' ? '30 tablets per box' : row[5] === 'capsule' ? '30 capsules per box' :
  row[5] === 'bottle' ? '2 bottles per pack' : row[5] === 'tube' ? '2 tubes per pack' : '10 sachets per box',row[5],row[6]] as Row]);
export const products = [...original, ...expanded].map(([brand,generic,strength,form,packageLabel,sellingUnit,basePrice], i) => ({
  key: 'product-' + String(i+1).padStart(2,'0'), basePrice,
  medicine: { brand,generic,strength,form,packageLabel,sellingUnit } satisfies NewMedicine,
}));
export const archiveMedicine: NewMedicine = { brand: 'Demo Archived Catalog Entry', generic: 'Synthetic reference item',
  strength: 'Demo strength', form: 'Tablet', packageLabel: '10 tablets per strip', sellingUnit: 'tablet' };
export const privateMedicine = (i: number): NewMedicine => ({ brand: 'Demo Private Submission ' + (i+1),
  generic: 'Synthetic catalog review item', strength: 'Demo strength', form: 'Tablet', packageLabel: '10 tablets per strip', sellingUnit: 'tablet' });
