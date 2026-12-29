import { create } from 'zustand';
import { clearLiveEvents, pushLiveEvent } from '../services/liveFeed';
import { resetSyncStatus } from '../services/syncStatus';
import {
  buildCatalogMenu,
  DEFAULT_IMAGE_BY_ID,
  DEFAULT_MENU_CATALOG,
  DEFAULT_MENU_ITEMS,
  MENU_CATALOG_LABELS,
  normalizePortionItems,
  PRICE_TABLE_VERSION,
  sortMenuItems,
  upgradeSavedMenu,
  withoutRemovedItems,
  type MenuCatalog,
} from '../data/menu';
import {
  clearClosedTablesAndSummarize,
  closeTableDirect,
  closeTableTransaction,
  getClosedSalesSince,
  getDaySummary,
  newTableId,
  recordPaymentTransaction,
  saveMenu,
  subscribeClosedSalesSince,
  subscribeMenu,
  subscribeTables,
  updateTable,
  setTable,
  type CloseTableResult,
  mutateTableItems,
} from '../services/firestoreOrg';
import { logAuditEvent } from '../services/auditLog';
import { notifyAdmins } from '../services/notifications';
import {
  ClosedSale,
  DaySummary,
  MenuItem,
  MenuItemInput,
  OrderItem,
  PaymentMethod,
  SplitPayment,
  Table,
} from '../types';
import {
  MAX_SPLIT_COUNT,
  MIN_SPLIT_COUNT,
  PAID_EPSILON,
  computeNextPaymentAmount,
  computeTotals,
  isPaidInFull,
  round2,
} from '../utils/billing';
import { formatDateKey } from '../utils/format';
import { generateId } from '../utils/id';
import { showAlert } from '../utils/alert';
import { withTimeout } from '../utils/timeout';
import type { Unsubscribe } from 'firebase/firestore';

// Escritas "dispare e esqueça" (não aguardadas pela UI) falhavam em
// silêncio — o usuário via a mudança sumir sem explicação quando o listener
// do Firestore revertia o valor otimista. Isso garante um aviso mínimo.
function warnAndAlert(context: string, title: string) {
  return (err: unknown) => {
    console.warn(`[usePosStore] ${context}`, err);
    showAlert(title, 'Verifique sua conexão e tente novamente.');
  };
}

interface CurrentUser {
  uid: string;
  displayName: string;
}

interface PosState {
  tables: Table[];
  closedSalesToday: ClosedSale[];
  // Início (ISO) da janela de "vendas de hoje" atualmente assinada — usado
  // pelo endDay para reler o Firestore direto do servidor nesse mesmo
  // recorte, em vez de confiar só na foto local do listener.
  salesWindowStart: string | null;
  menuItems: MenuItem[];
  // Cardápio padrão com que a casa trabalha (novo ou antigo), escolhido pelo
  // admin na tela de Cardápio.
  menuCatalog: MenuCatalog;
  currentDay: string;
  orgId: string | null;
  currentUser: CurrentUser | null;

  initOrgSync: (
    orgId: string,
    user: CurrentUser,
    options?: { liveToasts?: boolean; isAdmin?: boolean }
  ) => void;
  teardownOrgSync: () => void;
  saveMenuItems: (items: MenuItemInput[]) => Promise<boolean>;
  selectMenuCatalog: (catalog: MenuCatalog) => Promise<boolean>;

  openTable: (label: string, waiterName?: string) => string;
  renameTable: (tableId: string, label: string) => void;
  addItem: (tableId: string, menuItem: MenuItem, quantity?: number) => void;
  incrementItem: (tableId: string, orderItemId: string) => void;
  decrementItem: (tableId: string, orderItemId: string) => void;
  removeItem: (tableId: string, orderItemId: string) => void;
  toggleServiceFee: (tableId: string) => void;
  toggleSplit: (tableId: string) => void;
  setSplitCount: (tableId: string, count: number) => void;
  recordPayment: (tableId: string, method: PaymentMethod) => Promise<{ ok: boolean; fullyPaid: boolean }>;
  closeTable: (tableId: string) => Promise<CloseTableResult>;
  endDay: () => Promise<DaySummary | null>;
}

// Enche `image` (require() de asset local) a partir do catálogo padrão, por
// id — itens do Firestore nunca carregam imagem própria (ver MenuItemInput).
function stripImage(item: MenuItem): MenuItemInput {
  const { image, ...rest } = item;
  return rest;
}

// Itens retirados da casa (ex.: Porquinho) nunca aparecem, mesmo que o
// cardápio salvo no servidor ainda não tenha sido atualizado.
function hydrateMenu(items: MenuItemInput[]): MenuItem[] {
  return sortMenuItems(
    withoutRemovedItems(normalizePortionItems(items)).map((item) => ({
      ...item,
      image: DEFAULT_IMAGE_BY_ID[item.id],
    }))
  );
}

// Aplica os itens localmente antes de disparar a escrita no Firestore (que
// só volta pelo listener de `subscribeTables` depois de um round-trip). Sem
// isso, dois toques rápidos no +/- de um item (garçom apressado) leem o
// mesmo `tables` desatualizado e cada um escreve "quantidade + 1" a partir do
// mesmo valor antigo — um dos incrementos some silenciosamente.
function withItems(tables: Table[], tableId: string, items: OrderItem[]): Table[] {
  return tables.map((t) => (t.id === tableId ? { ...t, items } : t));
}

// Mesas com gravação de itens em andamento: enquanto houver, a versão local
// dos itens vale (o servidor responde depois do toque, e aplicar a resposta
// "atrasada" faria a quantidade piscar para trás entre dois toques rápidos).
const pendingOps = new Map<string, number>();
// Última escrita de itens em andamento por mesa (encadeada: a próxima espera
// a anterior terminar). recordPayment/closeTable esperam por essa promise
// antes de calcular o valor a cobrar ou fechar a mesa — senão, um item
// lançado um instante antes de pagar/fechar podia ficar de fora da conta (o
// pagamento/fechamento lia o documento do servidor antes da escrita do item
// chegar lá).
const pendingWrites = new Map<string, Promise<unknown>>();

function mergeRemote(remote: Table[], local: Table[]): Table[] {
  return remote.map((t) => {
    if ((pendingOps.get(t.id) ?? 0) === 0) return t;
    const localTable = local.find((l) => l.id === t.id);
    return localTable ? { ...t, items: localTable.items } : t;
  });
}

function itemsSignature(table: Table): string {
  return table.items.map((i) => `${i.id}:${i.quantity}`).join('|');
}

// Compara o que chegou do servidor com o que já está em tela e avisa sobre o
// que OUTRA pessoa fez (mesa aberta, fechada ou com pedido alterado). Mudanças
// feitas neste aparelho já estão no estado local e por isso não aparecem aqui.
function announceRemoteChanges(prev: Table[], next: Table[], myUid: string) {
  const prevById = new Map(prev.map((t) => [t.id, t]));
  for (const table of next) {
    const before = prevById.get(table.id);
    if (!before) {
      if (table.status === 'open' && table.openedByUserId !== myUid) {
        pushLiveEvent({
          icon: 'add-circle',
          text: `${table.openedByUserName ?? 'Alguém'} abriu a mesa ${table.label}`,
        });
      }
      continue;
    }
    if (before.status === 'open' && table.status === 'closed') {
      pushLiveEvent({ icon: 'checkmark-circle', text: `Mesa ${table.label} foi fechada` });
    } else if (table.status === 'open' && itemsSignature(before) !== itemsSignature(table)) {
      pushLiveEvent({ icon: 'sync', text: `Pedido da mesa ${table.label} foi atualizado` });
    }
  }
}

// Grava a mudança de itens no servidor somando-a à versão mais recente da mesa
// (transação). Se a transação não puder rodar por falta de conexão, cai para a
// gravação direta da lista já calculada localmente (que o Firestore enfileira
// e envia ao reconectar) — o mesmo comportamento de antes, só que sem perder
// pedidos de outro aparelho quando há rede.
// Devolve `true` só quando a escrita realmente aplicou a mudança no
// servidor — chamadores usam isso pra não registrar auditoria/notificar
// admins sobre algo que não aconteceu de fato (ex.: mesa fechada por outro
// aparelho um instante antes desta gravação chegar).
function commitItems(
  orgId: string,
  tableId: string,
  mutate: (items: OrderItem[]) => OrderItem[],
  optimistic: OrderItem[],
  failMessage: string
): Promise<boolean> {
  pendingOps.set(tableId, (pendingOps.get(tableId) ?? 0) + 1);
  const prior = pendingWrites.get(tableId) ?? Promise.resolve();
  const task = prior
    .catch(() => {})
    .then(() => mutateTableItems(orgId, tableId, mutate))
    .then((result) => {
      if (result === 'ok') return true;
      // Mesa fechada/removida em outro aparelho entre o toque do usuário e
      // esta gravação chegar ao servidor: não é uma falha de rede (não
      // relança), mas também não aplicou — avisa em vez de ficar em silêncio.
      showAlert('Mesa não está mais aberta', 'Essa alteração não foi salva porque a mesa foi fechada ou removida.');
      return false;
    })
    .catch((err: any) => {
      if (err?.code === 'unavailable') {
        return updateTable(orgId, tableId, { items: optimistic })
          .then(() => true)
          .catch((e) => {
            warnAndAlert('atualizar itens', failMessage)(e);
            return false;
          });
      }
      warnAndAlert('atualizar itens', failMessage)(err);
      return false;
    })
    .finally(() => {
      const left = (pendingOps.get(tableId) ?? 1) - 1;
      if (left > 0) {
        pendingOps.set(tableId, left);
        return;
      }
      pendingOps.delete(tableId);
      // Não força a mesa para `lastRemote` aqui: esse é o último snapshot
      // RECEBIDO, que pode ser anterior à gravação que acabou de ser
      // confirmada pelo servidor (a confirmação da escrita e a chegada do
      // snapshot do listener não têm ordem garantida). Forçar nesse caso
      // revertia o item/quantidade recém-lançado na tela até o snapshot
      // certo chegar. O snapshot desta própria gravação sempre chega — e,
      // como pendingOps já está zerado, o handler de subscribeTables vai
      // aplicá-lo sem precisar de ajuda daqui.
    });
  pendingWrites.set(tableId, task);
  return task;
}

// recordPayment/closeTable chamam isto antes de ler o documento da mesa, pra
// não calcular o valor a cobrar (ou fechar) com base num estado que ainda não
// inclui um item lançado um instante antes.
function waitPendingWrites(tableId: string): Promise<void> {
  const pending = pendingWrites.get(tableId);
  return pending ? pending.then(() => undefined, () => undefined) : Promise.resolve();
}

let tablesUnsubscribe: Unsubscribe | null = null;
let closedSalesUnsubscribe: Unsubscribe | null = null;
let menuUnsubscribe: Unsubscribe | null = null;
let dayRolloverTimer: ReturnType<typeof setInterval> | null = null;
// Evita gravar a atualização da tabela duas vezes se o servidor reenviar o
// documento antes de a primeira gravação terminar. Por orgId (não um único
// booleano): senão, trocar de organização rápido enquanto a gravação da
// anterior ainda está em andamento fazia a nova organização pular sua
// própria atualização, pensando que já estava em andamento.
const upgradingMenuOrgIds = new Set<string>();
let syncGeneration = 0;

export const usePosStore = create<PosState>((set, get) => ({
  tables: [],
  closedSalesToday: [],
  salesWindowStart: null,
  menuItems: DEFAULT_MENU_ITEMS,
  menuCatalog: DEFAULT_MENU_CATALOG,
  currentDay: formatDateKey(),
  orgId: null,
  currentUser: null,

  initOrgSync: (orgId, user, options) => {
    tablesUnsubscribe?.();
    closedSalesUnsubscribe?.();
    menuUnsubscribe?.();
    if (dayRolloverTimer) clearInterval(dayRolloverTimer);

    set({ orgId, currentUser: user, currentDay: formatDateKey() });

    pendingOps.clear();
    pendingWrites.clear();
    let firstTablesSnapshot = true;
    tablesUnsubscribe = subscribeTables(orgId, (remote) => {
      const local = get().tables;
      const merged = mergeRemote(remote, local);
      // A primeira leitura é o estado atual (histórico), não novidade.
      if (!firstTablesSnapshot && options?.liveToasts) announceRemoteChanges(local, merged, user.uid);
      firstTablesSnapshot = false;
      set({ tables: merged });
    });

    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    // Se o dia já foi encerrado antes nesta mesma data (em qualquer sessão
    // ou dispositivo), o corte de "vendas de hoje" precisa começar depois
    // desse fechamento, não da meia-noite — senão, ao sair e entrar de novo
    // no mesmo dia, as vendas já encerradas voltam a aparecer como se o dia
    // nunca tivesse sido fechado.
    // Cada initOrgSync ganha um número: uma leitura que termina depois de
    // outra sincronização já ter começado (novo login, mudança de papel, ou
    // a mesma org reiniciada) é descartada — antes, a checagem só por orgId
    // deixava duas escutas de vendas ligadas ao mesmo tempo nesse caso.
    const generation = ++syncGeneration;
    const subscribeSales = (since: string) => {
      if (generation !== syncGeneration) return;
      closedSalesUnsubscribe?.();
      set({ salesWindowStart: since });
      closedSalesUnsubscribe = subscribeClosedSalesSince(orgId, since, (closedSalesToday) =>
        set({ closedSalesToday })
      );
    };
    withTimeout(getDaySummary(orgId, formatDateKey()), 12000)
      .then((rollup) => {
        subscribeSales(
          rollup && rollup.closedAt > startOfToday.toISOString()
            ? rollup.closedAt
            : startOfToday.toISOString()
        );
      })
      .catch((err) => {
        // Sem rede na abertura (ou leitura presa): antes, as vendas de hoje
        // nunca eram assinadas e o Painel ficava com faturamento zerado até
        // recarregar o app. Começa da meia-noite e ajusta assim que o resumo
        // do dia puder ser lido.
        console.warn('[usePosStore] ler resumo do dia', err);
        subscribeSales(startOfToday.toISOString());
        getDaySummary(orgId, formatDateKey())
          .then((rollup) => {
            if (rollup && rollup.closedAt > startOfToday.toISOString()) subscribeSales(rollup.closedAt);
          })
          .catch(() => {});
      });

    // Se o app ficar aberto virando a meia-noite sem ninguém encerrar o dia,
    // a janela de "vendas de hoje" (e currentDay) nunca rolava pra frente —
    // o Painel continuava somando o dia anterior enquanto os Relatórios, que
    // calculam "hoje" na hora a partir do relógio, já mostravam outro dia.
    // Checar a cada minuto é suficiente (o valor só precisa estar certo
    // quando alguém olhar a tela, não no instante exato da virada).
    dayRolloverTimer = setInterval(() => {
      if (generation !== syncGeneration) {
        if (dayRolloverTimer) clearInterval(dayRolloverTimer);
        return;
      }
      const todayKey = formatDateKey();
      if (todayKey === get().currentDay) return;
      set({ currentDay: todayKey });
      const midnight = new Date();
      midnight.setHours(0, 0, 0, 0);
      subscribeSales(midnight.toISOString());
    }, 60000);

    menuUnsubscribe = subscribeMenu(orgId, (items, version, catalog) => {
      if (!items) {
        set({ menuItems: DEFAULT_MENU_ITEMS, menuCatalog: DEFAULT_MENU_CATALOG });
        return;
      }
      const hydrated = hydrateMenu(items);
      if (version >= PRICE_TABLE_VERSION) {
        set({ menuItems: hydrated, menuCatalog: catalog });
        return;
      }
      // Cardápio salvo com uma tabela mais antiga: TODOS passam a ver a versão
      // atualizada na hora (sem esperar ninguém). Quem é admin também grava no
      // servidor — uma vez só, porque a gravação sobe a versão e este ramo
      // deixa de valer. Itens criados pelo admin não são alterados.
      const upgraded = upgradeSavedMenu(hydrated, version, catalog);
      set({ menuItems: upgraded, menuCatalog: catalog });
      if (options?.isAdmin && !upgradingMenuOrgIds.has(orgId)) {
        upgradingMenuOrgIds.add(orgId);
        saveMenu(orgId, upgraded.map(stripImage), PRICE_TABLE_VERSION, catalog)
          .then(() =>
            logAuditEvent({
              orgId,
              userId: user.uid,
              userName: user.displayName,
              type: 'menu_updated',
              detail: 'Cardápio atualizado automaticamente',
            })
          )
          .catch((err) => console.warn('[usePosStore] atualizar tabela de preços', err))
          .finally(() => {
            upgradingMenuOrgIds.delete(orgId);
          });
      }
    });
  },

  teardownOrgSync: () => {
    syncGeneration += 1;
    pendingOps.clear();
    pendingWrites.clear();
    clearLiveEvents();
    resetSyncStatus();
    tablesUnsubscribe?.();
    closedSalesUnsubscribe?.();
    menuUnsubscribe?.();
    if (dayRolloverTimer) clearInterval(dayRolloverTimer);
    tablesUnsubscribe = null;
    closedSalesUnsubscribe = null;
    menuUnsubscribe = null;
    dayRolloverTimer = null;
    set({
      tables: [],
      closedSalesToday: [],
      salesWindowStart: null,
      menuItems: DEFAULT_MENU_ITEMS,
      menuCatalog: DEFAULT_MENU_CATALOG,
      orgId: null,
      currentUser: null,
    });
  },

  saveMenuItems: async (items) => {
    const { orgId, currentUser, menuCatalog } = get();
    if (!orgId) return false;
    try {
      await saveMenu(orgId, items, PRICE_TABLE_VERSION, menuCatalog);
      if (currentUser) {
        logAuditEvent({
          orgId,
          userId: currentUser.uid,
          userName: currentUser.displayName,
          type: 'menu_updated',
        });
      }
      return true;
    } catch (err) {
      console.warn('[usePosStore] salvar cardápio', err);
      return false;
    }
  },

  // Troca o cardápio da casa e já grava para toda a equipe: os itens padrão
  // passam a ser os do cardápio escolhido (com os preços dele) e os itens que
  // o admin criou continuam. Mesas abertas não mudam — o que já foi lançado
  // mantém o preço da hora do pedido.
  selectMenuCatalog: async (catalog) => {
    const { orgId, currentUser, menuItems, menuCatalog: previousCatalog } = get();
    if (!orgId) return false;
    const items = buildCatalogMenu(menuItems, catalog);
    const previousItems = menuItems;
    set({ menuItems: items, menuCatalog: catalog });
    try {
      await saveMenu(orgId, items.map(stripImage), PRICE_TABLE_VERSION, catalog);
      if (currentUser) {
        logAuditEvent({
          orgId,
          userId: currentUser.uid,
          userName: currentUser.displayName,
          type: 'menu_updated',
          detail: `Passou a usar o ${MENU_CATALOG_LABELS[catalog].toLowerCase()}`,
        });
      }
      return true;
    } catch (err) {
      console.warn('[usePosStore] trocar cardápio', err);
      set({ menuItems: previousItems, menuCatalog: previousCatalog });
      return false;
    }
  },

  openTable: (label, waiterName) => {
    const { orgId, currentUser, tables } = get();
    if (!orgId || !currentUser) return '';

    const trimmedLabel = label.trim();
    // A tela já bloqueia e avisa o usuário antes de chegar aqui — este é só
    // um guard silencioso contra chamadas concorrentes (ex.: duplo toque no
    // botão "Abrir Mesa" antes do primeiro clique navegar para longe da tela).
    const duplicate = tables.some(
      (t) => t.status === 'open' && t.label.trim().toLowerCase() === trimmedLabel.toLowerCase()
    );
    if (duplicate) return '';

    const id = newTableId(orgId);
    const newTable: Table = {
      id,
      label: trimmedLabel,
      waiterName: waiterName?.trim() || undefined,
      status: 'open',
      items: [],
      serviceFeeEnabled: false,
      splitEnabled: false,
      splitCount: MIN_SPLIT_COUNT,
      payments: [],
      openedAt: new Date().toISOString(),
      openedByUserId: currentUser.uid,
      openedByUserName: currentUser.displayName,
    };

    // Atualização local otimista, como todo outro mutador de mesa: sem ela,
    // uma navegação imediata para TableDetail (ver OpenTableScreen) podia
    // achar a mesa "não encontrada" até o snapshot do servidor chegar.
    set({ tables: [...tables, newTable] });
    setTable(orgId, newTable).catch(warnAndAlert('abrir mesa', 'Não foi possível abrir a mesa'));
    logAuditEvent({
      orgId,
      userId: currentUser.uid,
      userName: currentUser.displayName,
      type: 'table_opened',
      tableId: id,
      tableLabel: trimmedLabel,
    });
    notifyAdmins(orgId, 'Mesa aberta', `${currentUser.displayName} abriu a mesa ${trimmedLabel}.`);

    return id;
  },

  renameTable: (tableId, label) => {
    const { orgId, currentUser, tables } = get();
    if (!orgId || !currentUser) return;
    const table = tables.find((t) => t.id === tableId);
    if (!table || table.status !== 'open') return;
    const trimmed = label.trim();
    if (!trimmed || trimmed === table.label) return;
    // Mesmo bloqueio de "abrir mesa": dois blocos com o mesmo número deixam a
    // equipe sem saber qual é qual.
    const taken = tables.some(
      (t) =>
        t.id !== tableId &&
        t.status === 'open' &&
        t.label.trim().toLowerCase() === trimmed.toLowerCase()
    );
    if (taken) {
      showAlert('Mesa já existe', `Já há uma mesa aberta com o número "${trimmed}". Escolha outro.`);
      return;
    }

    // Atualização local otimista: sem ela, dois toques rápidos em "Salvar"
    // (ex.: corrigir o nome de novo logo em seguida) liam o mesmo `table.label`
    // antigo do `get()` até o round-trip do primeiro voltar.
    set({ tables: tables.map((t) => (t.id === tableId ? { ...t, label: trimmed } : t)) });
    updateTable(orgId, tableId, { label: trimmed }).catch(
      warnAndAlert('renomear mesa', 'Não foi possível renomear a mesa')
    );
    logAuditEvent({
      orgId,
      userId: currentUser.uid,
      userName: currentUser.displayName,
      type: 'table_renamed',
      tableId,
      tableLabel: trimmed,
      detail: `De "${table.label}" para "${trimmed}"`,
    });
  },

  addItem: (tableId, menuItem, quantity = 1) => {
    const { orgId, currentUser, tables } = get();
    if (!orgId || !currentUser) return;
    const table = tables.find((t) => t.id === tableId);
    if (!table) return;
    // Com a conta dividida e pelo menos uma pessoa já paga, o valor por
    // pessoa já foi usado para cobrar quem pagou — lançar mais item agora
    // mudaria o total e desequilibraria a divisão das pessoas seguintes sem
    // nenhum aviso. Mesma trava que já existe para taxa de serviço/divisão.
    if (table.splitEnabled && table.payments.length > 0) {
      showAlert(
        'Conta dividida em andamento',
        'Não dá para lançar novos itens com pagamentos já em andamento na divisão da conta.'
      );
      return;
    }

    // Id da linha gerado uma vez, fora da transação (que pode rodar de novo):
    // assim a mesma linha não é criada duas vezes numa nova tentativa.
    const newLine: OrderItem = {
      id: generateId('item'),
      menuItemId: menuItem.id,
      name: menuItem.name,
      category: menuItem.category,
      unitPrice: menuItem.price,
      quantity,
    };
    const existing = table.items.find((i) => i.menuItemId === menuItem.id);
    const items: OrderItem[] = existing
      ? table.items.map((i) => (i.id === existing.id ? { ...i, quantity: i.quantity + quantity } : i))
      : [...table.items, newLine];

    set({ tables: withItems(tables, tableId, items) });
    commitItems(
      orgId,
      tableId,
      (current) => {
        const found = current.find((i) => i.menuItemId === menuItem.id);
        if (found) {
          return current.map((i) => (i.id === found.id ? { ...i, quantity: i.quantity + quantity } : i));
        }
        return [...current, newLine];
      },
      items,
      'Não foi possível adicionar o item'
    ).then((applied) => {
      // Só registra auditoria/notifica admins se o item realmente entrou na
      // mesa — senão o log mentia sobre um item que sumiu (mesa fechada em
      // outro aparelho um instante antes desta escrita chegar).
      if (!applied) return;
      logAuditEvent({
        orgId,
        userId: currentUser.uid,
        userName: currentUser.displayName,
        type: 'items_added',
        tableId,
        tableLabel: table.label,
        detail: `${quantity}x ${menuItem.name}`,
      });
      notifyAdmins(
        orgId,
        'Itens adicionados',
        `${currentUser.displayName} adicionou ${quantity}x ${menuItem.name} na mesa ${table.label}.`
      );
    });
  },

  incrementItem: (tableId, orderItemId) => {
    const { orgId, tables } = get();
    if (!orgId) return;
    const table = tables.find((t) => t.id === tableId);
    if (!table) return;
    // Mesma trava de addItem: não mexe na quantidade com a divisão da conta
    // já em pagamento.
    if (table.splitEnabled && table.payments.length > 0) {
      showAlert(
        'Conta dividida em andamento',
        'Não dá para alterar itens com pagamentos já em andamento na divisão da conta.'
      );
      return;
    }
    const items = table.items.map((i) =>
      i.id === orderItemId ? { ...i, quantity: i.quantity + 1 } : i
    );
    set({ tables: withItems(tables, tableId, items) });
    commitItems(
      orgId,
      tableId,
      (current) => current.map((i) => (i.id === orderItemId ? { ...i, quantity: i.quantity + 1 } : i)),
      items,
      'Não foi possível atualizar o item'
    );
  },

  decrementItem: (tableId, orderItemId) => {
    const { orgId, tables } = get();
    if (!orgId) return;
    const table = tables.find((t) => t.id === tableId);
    if (!table) return;
    // Mesma trava de addItem: não mexe na quantidade com a divisão da conta
    // já em pagamento.
    if (table.splitEnabled && table.payments.length > 0) {
      showAlert(
        'Conta dividida em andamento',
        'Não dá para alterar itens com pagamentos já em andamento na divisão da conta.'
      );
      return;
    }
    const items = table.items
      .map((i) => (i.id === orderItemId ? { ...i, quantity: i.quantity - 1 } : i))
      .filter((i) => i.quantity > 0);
    set({ tables: withItems(tables, tableId, items) });
    commitItems(
      orgId,
      tableId,
      (current) =>
        current
          .map((i) => (i.id === orderItemId ? { ...i, quantity: i.quantity - 1 } : i))
          .filter((i) => i.quantity > 0),
      items,
      'Não foi possível atualizar o item'
    );
  },

  removeItem: (tableId, orderItemId) => {
    const { orgId, tables } = get();
    if (!orgId) return;
    const table = tables.find((t) => t.id === tableId);
    if (!table) return;
    // Mesma trava de addItem: não mexe na quantidade com a divisão da conta
    // já em pagamento.
    if (table.splitEnabled && table.payments.length > 0) {
      showAlert(
        'Conta dividida em andamento',
        'Não dá para remover itens com pagamentos já em andamento na divisão da conta.'
      );
      return;
    }
    const items = table.items.filter((i) => i.id !== orderItemId);
    set({ tables: withItems(tables, tableId, items) });
    commitItems(
      orgId,
      tableId,
      (current) => current.filter((i) => i.id !== orderItemId),
      items,
      'Não foi possível remover o item'
    );
  },

  toggleServiceFee: (tableId) => {
    const { orgId, tables } = get();
    if (!orgId) return;
    const table = tables.find((t) => t.id === tableId);
    // Mesma trava de toggleSplit/setSplitCount: depois do primeiro pagamento,
    // o total já foi usado para calcular a parcela de quem pagou — mudar a
    // taxa de serviço agora deixaria a divisão desigual sem aviso nenhum.
    if (!table || table.payments.length > 0) return;
    // Atualização local otimista: sem ela, dois toques rápidos no switch
    // liam o mesmo `serviceFeeEnabled` antigo do `get()` até o round-trip do
    // primeiro toque voltar, e o segundo toque virava um no-op (parecia que
    // só um dos dois toques "pegou", ou que o switch tinha voltado sozinho).
    const next = !table.serviceFeeEnabled;
    set({ tables: tables.map((t) => (t.id === tableId ? { ...t, serviceFeeEnabled: next } : t)) });
    updateTable(orgId, tableId, { serviceFeeEnabled: next }).catch(
      warnAndAlert('atualizar taxa de serviço', 'Não foi possível atualizar a taxa de serviço')
    );
  },

  toggleSplit: (tableId) => {
    const { orgId, tables } = get();
    if (!orgId) return;
    const table = tables.find((t) => t.id === tableId);
    if (!table || table.payments.length > 0) return;
    const next = !table.splitEnabled;
    set({ tables: tables.map((t) => (t.id === tableId ? { ...t, splitEnabled: next } : t)) });
    updateTable(orgId, tableId, { splitEnabled: next }).catch(
      warnAndAlert('atualizar divisão de conta', 'Não foi possível atualizar a divisão da conta')
    );
  },

  setSplitCount: (tableId, count) => {
    const { orgId, tables } = get();
    if (!orgId) return;
    const table = tables.find((t) => t.id === tableId);
    if (!table || table.payments.length > 0) return;
    const clamped = Math.min(MAX_SPLIT_COUNT, Math.max(MIN_SPLIT_COUNT, Math.round(count)));
    set({ tables: tables.map((t) => (t.id === tableId ? { ...t, splitCount: clamped } : t)) });
    updateTable(orgId, tableId, { splitCount: clamped }).catch(
      warnAndAlert('atualizar divisão de conta', 'Não foi possível atualizar a divisão da conta')
    );
  },

  recordPayment: async (tableId, method) => {
    const { orgId, currentUser, tables } = get();
    if (!orgId || !currentUser) return { ok: false, fullyPaid: false };
    const table = tables.find((t) => t.id === tableId);
    if (!table) return { ok: false, fullyPaid: false };

    // Espera qualquer item ainda sendo gravado nesta mesa chegar ao servidor
    // antes de calcular o valor a cobrar — senão um item lançado um instante
    // antes de pagar podia ficar de fora da conta.
    await waitPendingWrites(tableId);

    // Transação (não o `amount`/`payments` calculados a partir do estado
    // local): o valor da parcela e a checagem de "já está tudo pago" são
    // recalculados no servidor a partir do documento fresco, pra dois
    // pagamentos simultâneos na mesma mesa dividida (dois garçons cobrando
    // ao mesmo tempo) não se sobrescreverem.
    let amount: number;
    let fullyPaid: boolean;
    try {
      const result = await recordPaymentTransaction(orgId, tableId, {
        id: generateId('pay'),
        method,
        paidAt: new Date().toISOString(),
      });
      if (result.status !== 'ok') return { ok: result.status === 'already-paid', fullyPaid: result.fullyPaid };
      amount = result.amount;
      fullyPaid = result.fullyPaid;
    } catch (err: any) {
      if (err?.code !== 'unavailable') throw err;
      // Sem conexão, a transação não roda (exige ida e volta ao servidor).
      // Calcula a partir do estado já em tela (mesma conta que o servidor
      // faria) e grava direto — o Firestore enfileira e envia sozinho ao
      // reconectar, igual já acontece com itens lançados offline. Perde a
      // proteção contra dois pagamentos simultâneos na mesma mesa dividida,
      // mas só quando os dois aparelhos estão offline ao mesmo tempo — nesse
      // caso não existe mesmo como consultar o servidor pra evitar a corrida.
      amount = computeNextPaymentAmount(table);
      if (amount <= 0) return { ok: true, fullyPaid: isPaidInFull(table) };
      const payment: SplitPayment = { id: generateId('pay'), method, paidAt: new Date().toISOString(), amount };
      const payments = [...table.payments, payment];
      try {
        await updateTable(orgId, tableId, { payments });
      } catch (e) {
        warnAndAlert('registrar pagamento', 'Não foi possível registrar o pagamento')(e);
        return { ok: false, fullyPaid: false };
      }
      set({ tables: get().tables.map((t) => (t.id === tableId ? { ...t, payments } : t)) });
      fullyPaid = isPaidInFull({ ...table, payments });
    }

    logAuditEvent({
      orgId,
      userId: currentUser.uid,
      userName: currentUser.displayName,
      type: 'payment_recorded',
      tableId,
      tableLabel: table.label,
      detail: `${PAYMENT_METHOD_LABEL[method]} · ${amount.toFixed(2)}`,
    });
    notifyAdmins(
      orgId,
      'Pagamento registrado',
      `${currentUser.displayName} registrou ${PAYMENT_METHOD_LABEL[method]} (R$ ${amount.toFixed(2)}) na mesa ${table.label}.`
    );
    return { ok: true, fullyPaid };
  },

  closeTable: async (tableId) => {
    const { orgId, currentUser, tables } = get();
    if (!orgId || !currentUser) return 'not-found';
    const table = tables.find((t) => t.id === tableId);
    if (!table) return 'not-found';

    // Mesmo motivo do recordPayment: sem isso, fechar a mesa logo após
    // lançar um item podia gerar a venda sem aquele item.
    await waitPendingWrites(tableId);

    const saleId = generateId('sale');
    let result: CloseTableResult;
    try {
      result = await closeTableTransaction(orgId, tableId, saleId, {
        userId: currentUser.uid,
        userName: currentUser.displayName,
      });
    } catch (err: any) {
      if (err?.code !== 'unavailable') throw err;
      // Mesmo caso do recordPayment: sem conexão, valida com o que já está
      // em tela (mesma regra que o servidor aplicaria) e grava direto num
      // writeBatch — fica na fila do Firestore e sai sozinho ao reconectar.
      if (table.status !== 'open') {
        result = 'not-open';
      } else if (!isPaidInFull(table)) {
        result = 'unpaid';
      } else {
        const { subtotal, serviceFeeAmount, total } = computeTotals(table.items, table.serviceFeeEnabled);
        const closedAt = new Date().toISOString();
        const sale: ClosedSale = {
          id: saleId,
          tableLabel: table.label,
          waiterName: table.waiterName,
          items: table.items,
          subtotal,
          serviceFeeAmount,
          total,
          payments: table.payments,
          openedAt: table.openedAt,
          closedAt,
          openedByUserId: table.openedByUserId,
          openedByUserName: table.openedByUserName,
          closedByUserId: currentUser.uid,
          closedByUserName: currentUser.displayName,
        };
        await closeTableDirect(orgId, tableId, saleId, sale, {
          status: 'closed',
          closedAt,
          subtotal,
          serviceFeeAmount,
          total,
          closedByUserId: currentUser.uid,
          closedByUserName: currentUser.displayName,
        });
        result = 'ok';
      }
    }

    if (result === 'ok') {
      // Atualização local otimista: sem ela, o snapshot do Firestore que
      // confirma o próprio fechamento chega com `status` ainda "antigo" no
      // estado local (nunca tinha sido atualizado), e announceRemoteChanges
      // interpreta isso como OUTRO aparelho tendo fechado a mesa — a própria
      // pessoa que fechou via o toast "Mesa X foi fechada" como se fosse
      // novidade de outra pessoa.
      set({
        tables: get().tables.map((t) =>
          t.id === tableId
            ? {
                ...t,
                status: 'closed' as const,
                closedAt: new Date().toISOString(),
                closedByUserId: currentUser.uid,
                closedByUserName: currentUser.displayName,
              }
            : t
        ),
      });
      logAuditEvent({
        orgId,
        userId: currentUser.uid,
        userName: currentUser.displayName,
        type: 'table_closed',
        tableId,
        tableLabel: table.label,
      });
      notifyAdmins(orgId, 'Mesa fechada', `${currentUser.displayName} fechou a mesa ${table.label}.`);
    }

    return result;
  },

  endDay: async () => {
    const { orgId, currentUser, salesWindowStart, currentDay } = get();
    if (!orgId || !currentUser) return null;

    // Lido direto do servidor (não da foto local de `closedSalesToday`): o
    // listener local pode estar alguns instantes atrasado, especialmente
    // quando o fechamento de uma mesa e o encerramento do dia acontecem em
    // dispositivos diferentes — nesse caso, encerrar com base no listener
    // deixaria essa venda de fora do rollup do dia para sempre (a próxima
    // janela começa depois deste corte).
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const since = salesWindowStart ?? startOfToday.toISOString();
    const sales = await getClosedSalesSince(orgId, since);

    if (sales.length === 0) {
      set({ currentDay: formatDateKey() });
      return null;
    }

    const paymentBreakdown: Record<PaymentMethod, number> = {
      pix: 0,
      dinheiro: 0,
      debito: 0,
      credito: 0,
    };
    let totalRevenue = 0;
    sales.forEach((sale) => {
      sale.payments.forEach((payment) => {
        paymentBreakdown[payment.method] = round2(
          paymentBreakdown[payment.method] + payment.amount
        );
      });
      totalRevenue += sale.total;
    });

    // O rótulo do dia é o do PRIMEIRO fechamento do turno (as vendas vêm da mais
    // nova para a mais antiga). `currentDay` é gravado quando o app abre e fica
    // velho num app deixado aberto por dias — usá-lo aqui gravava o resumo na
    // data errada e podia sobrescrever o de outro dia.
    const firstClosedAt = new Date(sales[sales.length - 1].closedAt);
    const shiftDate = Number.isNaN(firstClosedAt.getTime()) ? currentDay : formatDateKey(firstClosedAt);

    const closedAt = new Date().toISOString();
    const summary: DaySummary = {
      date: shiftDate,
      totalRevenue: round2(totalRevenue),
      sales,
      closedAt,
      paymentBreakdown,
    };

    await clearClosedTablesAndSummarize(orgId, {
      date: shiftDate,
      totalRevenue: summary.totalRevenue,
      paymentBreakdown,
      closedAt,
    });

    // Reinicia a janela de "vendas de hoje" a partir de agora — sem isso, o
    // Dashboard (faturamento, ticket médio, mais vendidos) continuaria
    // somando as vendas do turno recém-encerrado com as do próximo turno
    // sempre que ambos caírem no mesmo dia civil.
    closedSalesUnsubscribe?.();
    closedSalesUnsubscribe = subscribeClosedSalesSince(orgId, closedAt, (closedSalesToday) =>
      set({ closedSalesToday })
    );

    set({ currentDay: formatDateKey(), closedSalesToday: [], salesWindowStart: closedAt });

    return summary;
  },
}));

const PAYMENT_METHOD_LABEL: Record<PaymentMethod, string> = {
  pix: 'PIX',
  dinheiro: 'Dinheiro',
  debito: 'Débito',
  credito: 'Crédito',
};

// --- Selectors / helpers ---

export function getOpenTables(tables: Table[]): Table[] {
  return tables.filter((t) => t.status === 'open');
}

// Ordena pelo número da mesa (não pelo texto): "2" vem antes de "10", em vez
// da ordem alfabética ("10" < "2"). Rótulos sem número (ex.: "Balcão") vão
// para o fim, em ordem alfabética entre si.
export function compareTableLabel(a: Table, b: Table): number {
  const na = Number(a.label);
  const nb = Number(b.label);
  const aIsNum = a.label.trim() !== '' && Number.isFinite(na);
  const bIsNum = b.label.trim() !== '' && Number.isFinite(nb);
  if (aIsNum && bIsNum) return na - nb;
  if (aIsNum) return -1;
  if (bIsNum) return 1;
  return a.label.localeCompare(b.label, 'pt-BR');
}

export function getTableCurrentTotal(table: Table): number {
  return computeTotals(table.items, table.serviceFeeEnabled).total;
}

export function getTodayRevenue(closedSalesToday: ClosedSale[]): number {
  return closedSalesToday.reduce((sum, sale) => sum + sale.total, 0);
}

export function getPaidTotal(table: Table): number {
  return round2(table.payments.reduce((sum, p) => sum + p.amount, 0));
}

export function getRemainingAmount(table: Table): number {
  const { total } = computeTotals(table.items, table.serviceFeeEnabled);
  return Math.max(0, round2(total - getPaidTotal(table)));
}

// Valor por pessoa "teórico" (total / splitCount), usado para exibição no
// card de resumo. Arredondado para 2 casas decimais.
export function getSplitUnitAmount(table: Table): number {
  const { total } = computeTotals(table.items, table.serviceFeeEnabled);
  return round2(total / table.splitCount);
}

export function getPaidPeopleCount(table: Table): number {
  return table.payments.length;
}

export function isTableFullyPaid(table: Table): boolean {
  return getRemainingAmount(table) <= PAID_EPSILON;
}

export function getNextPaymentAmount(table: Table): number {
  return computeNextPaymentAmount(table);
}

export interface TopSellingItem {
  menuItemId: string;
  name: string;
  quantity: number;
}

export function getTopSellingItems(
  tables: Table[],
  closedSalesToday: ClosedSale[],
  limit = 5
): TopSellingItem[] {
  const counts = new Map<string, TopSellingItem>();

  // Closed tables' items are already represented in closedSalesToday, so
  // only open tables are included here to avoid double-counting.
  const allItems: OrderItem[] = [
    ...getOpenTables(tables).flatMap((t) => t.items),
    ...closedSalesToday.flatMap((s) => s.items),
  ];

  allItems.forEach((item) => {
    const existing = counts.get(item.menuItemId);
    if (existing) {
      existing.quantity += item.quantity;
    } else {
      counts.set(item.menuItemId, {
        menuItemId: item.menuItemId,
        name: item.name,
        quantity: item.quantity,
      });
    }
  });

  return Array.from(counts.values())
    .sort((a, b) => b.quantity - a.quantity)
    .slice(0, limit);
}

export { MAX_SPLIT_COUNT, MIN_SPLIT_COUNT, PAID_EPSILON, SERVICE_FEE_RATE } from '../utils/billing';
