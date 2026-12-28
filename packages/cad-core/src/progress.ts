/**
 * Andamento de um cálculo longo: o texto curto da etapa e a fração concluída (0 a 1; `null` quando a etapa não tem
 * como medir o avanço). Os planos do desenho (curvas de nível, volume entre superfícies, plataforma, análise do
 * alinhamento) chamam o relator entre as etapas; quem os executa fora do fio principal (Web Worker) repassa o
 * andamento à interface. O relator é opcional e nunca altera o resultado.
 */
export type ProgressReporter = (stage: string, fraction: number | null) => void;

/** Relator que não faz nada (padrão quando ninguém acompanha o cálculo). */
export const NO_PROGRESS: ProgressReporter = () => undefined;
