// Contador de telas de operação crítica (abrir mesa, lançar pedido, fechar
// mesa) atualmente montadas. Usado por useAppUpdate para nunca recarregar o
// app sozinho enquanto uma dessas telas está aberta — mesmo quando ninguém
// está digitando (ex.: escolhendo itens ou forma de pagamento só com toques,
// sem nenhum campo de texto focado).
let count = 0;

export function enterCriticalFlow(): void {
  count += 1;
}

export function exitCriticalFlow(): void {
  count = Math.max(0, count - 1);
}

export function isInCriticalFlow(): boolean {
  return count > 0;
}
