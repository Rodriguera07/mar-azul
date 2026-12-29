import { useEffect } from 'react';
import { enterCriticalFlow, exitCriticalFlow } from '../utils/criticalFlow';

// Marca a tela como "em uso" enquanto estiver montada, para useAppUpdate
// nunca recarregar o app sozinho no meio de abrir mesa, lançar pedido ou
// fechar mesa — fluxos feitos em boa parte só por toque, sem nenhum campo de
// texto focado (ver isUserBusy em useAppUpdate.ts).
export function useCriticalFlow(): void {
  useEffect(() => {
    enterCriticalFlow();
    return () => exitCriticalFlow();
  }, []);
}
