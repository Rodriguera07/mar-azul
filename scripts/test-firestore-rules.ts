// Testa firestore.rules contra o emulador local, cobrindo tanto os fluxos
// legítimos (não podem quebrar) quanto os dois ataques que a trava de
// payments.size() foi desenhada para bloquear. Roda com
// `firebase emulators:exec --only firestore "npx tsx scripts/test-firestore-rules.ts"`.
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { readFileSync } from 'fs';
import { addDoc, collection, doc, setDoc, updateDoc } from 'firebase/firestore';

const ORG_ID = 'org1';
const ADMIN_UID = 'admin1';
const STAFF_UID = 'staff1';

let testEnv: RulesTestEnvironment;
let failures = 0;

function check(label: string, pass: boolean) {
  console.log(`${pass ? 'OK  ' : 'FAIL'} ${label}`);
  if (!pass) failures++;
}

async function seedOrgAndMembers() {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'organizations', ORG_ID), { name: 'Org 1', ownerId: ADMIN_UID, createdAt: new Date().toISOString() });
    await setDoc(doc(db, 'users', ADMIN_UID), { orgId: ORG_ID, role: 'admin' });
    await setDoc(doc(db, 'users', STAFF_UID), { orgId: ORG_ID, role: 'staff' });
    await setDoc(doc(db, 'organizations', ORG_ID, 'users', ADMIN_UID), {
      uid: ADMIN_UID, orgId: ORG_ID, email: 'a@a.com', displayName: 'Admin', role: 'admin', active: true, createdAt: new Date().toISOString(), createdBy: ADMIN_UID,
    });
    await setDoc(doc(db, 'organizations', ORG_ID, 'users', STAFF_UID), {
      uid: STAFF_UID, orgId: ORG_ID, email: 's@s.com', displayName: 'Staff', role: 'staff', active: true, createdAt: new Date().toISOString(), createdBy: ADMIN_UID,
    });
  });
}

function baseTable(overrides: Record<string, unknown> = {}) {
  return {
    label: '7',
    status: 'open',
    items: [{ id: 'i1', menuItemId: 'm1', name: 'X', category: 'bebida', unitPrice: 10, quantity: 1 }],
    serviceFeeEnabled: false,
    splitEnabled: false,
    splitCount: 2,
    payments: [],
    openedAt: new Date().toISOString(),
    openedByUserId: STAFF_UID,
    openedByUserName: 'Staff',
    ...overrides,
  };
}

async function run() {
  testEnv = await initializeTestEnvironment({
    projectId: 'rules-test',
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 },
  });

  await seedOrgAndMembers();
  const staffDb = testEnv.authenticatedContext(STAFF_UID, {}).firestore();

  // --- Fluxos legítimos que NÃO podem quebrar ---

  const tableRef = doc(collection(staffDb, 'organizations', ORG_ID, 'tables'), 'tbl1');
  await testEnv.withSecurityRulesDisabled(async (ctx) => setDoc(doc(ctx.firestore(), 'organizations', ORG_ID, 'tables', 'tbl1'), baseTable()));

  check('staff pode ligar taxa de serviço ANTES de qualquer pagamento', await assertSucceeds(
    updateDoc(tableRef, { serviceFeeEnabled: true })
  ).then(() => true).catch(() => false));

  check('staff pode adicionar item mesmo sem pagamento (fluxo normal)', await assertSucceeds(
    updateDoc(tableRef, { items: [...baseTable().items, { id: 'i2', menuItemId: 'm2', name: 'Y', category: 'bebida', unitPrice: 5, quantity: 1 }] })
  ).then(() => true).catch(() => false));

  // Registra um pagamento (payments.size() passa de 0 -> 1): precisa continuar permitido.
  check('staff pode registrar o primeiro pagamento', await assertSucceeds(
    updateDoc(tableRef, { payments: [{ id: 'p1', method: 'pix', amount: 5, paidAt: new Date().toISOString() }] })
  ).then(() => true).catch(() => false));

  // Com payments.size() > 0 agora, itens ainda devem poder mudar (não trancamos items).
  check('staff ainda pode adicionar item DEPOIS de um pagamento parcial (fluxo existente)', await assertSucceeds(
    updateDoc(tableRef, { items: [...baseTable().items] })
  ).then(() => true).catch(() => false));

  // Fechar a mesa normalmente (status closed, closedByUserId = self), sem tocar fee/split.
  check('staff pode fechar a própria mesa (sem mudar fee/split)', await assertSucceeds(
    updateDoc(tableRef, { status: 'closed', closedByUserId: STAFF_UID, closedByUserName: 'Staff', closedAt: new Date().toISOString() })
  ).then(() => true).catch(() => false));

  // closedSales com pagamento real -> deve passar.
  check('criar closedSales com pagamento real é permitido', await assertSucceeds(
    addDoc(collection(staffDb, 'organizations', ORG_ID, 'closedSales'), {
      tableLabel: '7', items: baseTable().items, subtotal: 10, serviceFeeAmount: 0, total: 10,
      payments: [{ id: 'p1', method: 'pix', amount: 10, paidAt: new Date().toISOString() }],
      openedAt: new Date().toISOString(), closedAt: new Date().toISOString(),
      closedByUserId: STAFF_UID, closedByUserName: 'Staff',
    })
  ).then(() => true).catch(() => false));

  // Mesa sem item nenhum, total 0, fecha sem pagamento -> deve continuar permitido.
  check('fechar venda com total 0 (mesa vazia) sem pagamento é permitido', await assertSucceeds(
    addDoc(collection(staffDb, 'organizations', ORG_ID, 'closedSales'), {
      tableLabel: '8', items: [], subtotal: 0, serviceFeeAmount: 0, total: 0,
      payments: [],
      openedAt: new Date().toISOString(), closedAt: new Date().toISOString(),
      closedByUserId: STAFF_UID, closedByUserName: 'Staff',
    })
  ).then(() => true).catch(() => false));

  // --- Ataques que PRECISAM ser bloqueados ---

  await testEnv.withSecurityRulesDisabled(async (ctx) => setDoc(doc(ctx.firestore(), 'organizations', ORG_ID, 'tables', 'tbl2'), baseTable({
    payments: [{ id: 'p1', method: 'pix', amount: 5, paidAt: new Date().toISOString() }],
  })));
  const tableRef2 = doc(staffDb, 'organizations', ORG_ID, 'tables', 'tbl2');

  check('BLOQUEIA desligar taxa de serviço depois de já ter pagamento registrado', await assertFails(
    updateDoc(tableRef2, { serviceFeeEnabled: true })
  ).then(() => true).catch(() => false));

  check('BLOQUEIA mudar splitCount depois de já ter pagamento registrado', await assertFails(
    updateDoc(tableRef2, { splitCount: 5 })
  ).then(() => true).catch(() => false));

  check('BLOQUEIA criar venda forjada (total > 0, sem nenhum pagamento)', await assertFails(
    addDoc(collection(staffDb, 'organizations', ORG_ID, 'closedSales'), {
      tableLabel: '9', items: baseTable().items, subtotal: 10, serviceFeeAmount: 0, total: 10,
      payments: [],
      openedAt: new Date().toISOString(), closedAt: new Date().toISOString(),
      closedByUserId: STAFF_UID, closedByUserName: 'Staff',
    })
  ).then(() => true).catch(() => false));

  await testEnv.cleanup();

  if (failures > 0) {
    console.error(`\n${failures} verificação(ões) falharam.`);
    process.exit(1);
  }
  console.log('\nTODAS AS VERIFICAÇÕES DE REGRAS PASSARAM');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
