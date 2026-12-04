// Fonte única da regra de vencimento da mensalidade do app (sempre dia 02).
// Usada tanto pelo banner (DashboardScreen) quanto pelo lembrete em forma de
// notificação disparado na abertura do app — assim os dois nunca divergem.
export type MensalidadeStatus = 'today' | 'overdue' | 'upcoming' | 'normal';

export const MENSALIDADE_DUE_DAY = 2;
const GRACE_DAYS = 5; // janela em que o status é "vencida há X dias"
const UPCOMING_DAYS = 5; // janela em que o status passa a contar os dias

export function getMensalidadeStatus(now: Date): { status: MensalidadeStatus; days: number } {
  const todayMid = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const date = now.getDate();

  // Se ainda não passou do dia 02 deste mês, o próximo vencimento é este
  // mês; senão, já é o dia 02 do mês seguinte (o Date normaliza virada de
  // ano/mês sozinho).
  const nextDue =
    date <= MENSALIDADE_DUE_DAY
      ? new Date(now.getFullYear(), now.getMonth(), MENSALIDADE_DUE_DAY)
      : new Date(now.getFullYear(), now.getMonth() + 1, MENSALIDADE_DUE_DAY);
  const prevDue =
    date <= MENSALIDADE_DUE_DAY
      ? new Date(now.getFullYear(), now.getMonth() - 1, MENSALIDADE_DUE_DAY)
      : new Date(now.getFullYear(), now.getMonth(), MENSALIDADE_DUE_DAY);

  const daysUntilNext = Math.round((nextDue.getTime() - todayMid.getTime()) / 86400000);
  const daysSincePrev = Math.round((todayMid.getTime() - prevDue.getTime()) / 86400000);

  if (daysUntilNext === 0) return { status: 'today', days: 0 };
  if (daysSincePrev >= 1 && daysSincePrev <= GRACE_DAYS) return { status: 'overdue', days: daysSincePrev };
  if (daysUntilNext >= 1 && daysUntilNext <= UPCOMING_DAYS) return { status: 'upcoming', days: daysUntilNext };
  return { status: 'normal', days: 0 };
}

export function getMensalidadeCopy(status: MensalidadeStatus, days: number): { title: string; subtitle: string } {
  const title =
    status === 'today'
      ? 'Mensalidade vence hoje'
      : status === 'overdue'
        ? `Mensalidade vencida há ${days} dia${days > 1 ? 's' : ''}`
        : status === 'upcoming'
          ? days === 1
            ? 'Mensalidade vence amanhã'
            : `Mensalidade vence em ${days} dias`
          : 'Mensalidade do aplicativo';

  const subtitle =
    status === 'today'
      ? 'Garanta o pagamento até o fim do dia para manter o app ativo sem interrupções.'
      : status === 'overdue'
        ? 'Regularize o quanto antes para evitar a suspensão do acesso.'
        : status === 'upcoming'
          ? 'O vencimento é sempre todo dia 02. Organize o pagamento com antecedência.'
          : 'Vencimento fixo todo dia 02 de cada mês.';

  return { title, subtitle };
}
