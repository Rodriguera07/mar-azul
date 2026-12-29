import { Ionicons } from '@expo/vector-icons';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AnimatedPressable } from '../components/AnimatedPressable';
import { Button } from '../components/Button';
import { MissingTable } from '../components/MissingTable';
import { ConfirmModal } from '../components/ConfirmModal';
import { PaymentMethodButton } from '../components/PaymentMethodButton';
import { ScreenBar } from '../components/ScreenBar';
import { useCriticalFlow } from '../hooks/useCriticalFlow';
import { useResponsiveContent, widthForColumns } from '../hooks/useResponsiveContent';
import {
  getNextPaymentAmount,
  getPaidPeopleCount,
  getPaidTotal,
  getRemainingAmount,
  usePosStore,
} from '../context/usePosStore';
import { RootStackParamList } from '../navigation/types';
import { colors, elevationShadow, font, shape, spacing, typography } from '../theme';
import { PaymentMethod } from '../types';
import { showAlert } from '../utils/alert';
import { computeTotals } from '../utils/billing';
import { formatCurrency } from '../utils/format';

type Props = NativeStackScreenProps<RootStackParamList, 'CloseTable'>;

const PAYMENT_OPTIONS: { method: PaymentMethod; label: string; icon: keyof typeof Ionicons.glyphMap; color: string }[] = [
  { method: 'pix', label: 'PIX', icon: 'qr-code-outline', color: colors.pix },
  { method: 'dinheiro', label: 'Dinheiro', icon: 'cash-outline', color: colors.cash },
  { method: 'debito', label: 'Débito', icon: 'card-outline', color: colors.debit },
  { method: 'credito', label: 'Crédito', icon: 'card', color: colors.credit },
];

const METHOD_META: Record<PaymentMethod, { icon: keyof typeof Ionicons.glyphMap; color: string }> = {
  pix: { icon: 'qr-code-outline', color: colors.pix },
  dinheiro: { icon: 'cash-outline', color: colors.cash },
  debito: { icon: 'card-outline', color: colors.debit },
  credito: { icon: 'card', color: colors.credit },
};

export function CloseTableScreen({ navigation, route }: Props) {
  useCriticalFlow();
  // `route.params` pode vir vazio (tela reaberta sem parâmetros): sem este
  // cuidado, a desestruturação lançava erro e a tela ficava em branco.
  const tableId = route.params?.tableId ?? '';
  const table = usePosStore((s) => s.tables.find((t) => t.id === tableId));
  const recordPayment = usePosStore((s) => s.recordPayment);
  const closeTable = usePosStore((s) => s.closeTable);
  const [selected, setSelected] = useState<PaymentMethod | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [showNoConsumptionConfirm, setShowNoConsumptionConfirm] = useState(false);
  const { contentStyle, paymentColumns } = useResponsiveContent();
  const paymentButtonWidth = widthForColumns(paymentColumns);

  if (!table) return <MissingTable onBack={() => navigation.goBack()} />;

  const hasConsumption = table.items.length > 0;
  const { subtotal, serviceFeeAmount, total } = computeTotals(table.items, table.serviceFeeEnabled);

  const isSplit = table.splitEnabled;
  const paidCount = getPaidPeopleCount(table);
  const paidTotal = getPaidTotal(table);
  const remaining = getRemainingAmount(table);
  const nextAmount = getNextPaymentAmount(table);
  const currentPersonNumber = Math.min(paidCount + 1, table.splitCount);

  const handleConfirm = async () => {
    if (!selected) return;
    setConfirming(true);

    let paymentResult: { ok: boolean; fullyPaid: boolean };
    try {
      paymentResult = await recordPayment(tableId, selected);
    } catch (err) {
      setConfirming(false);
      showAlert('Erro ao registrar pagamento', 'Verifique sua conexão e tente novamente.');
      return;
    }

    // `fullyPaid` vem da própria transação do pagamento, recalculado no
    // servidor a partir do documento fresco — não do `remaining`/`nextAmount`
    // lidos no início desta função, que podem estar desatualizados se outro
    // dispositivo pagou a mesma mesa dividida nesse meio-tempo.
    if (paymentResult.fullyPaid) {
      try {
        const result = await closeTable(tableId);
        if (result === 'ok') {
          navigation.popToTop();
          return;
        }
        if (result === 'not-open' || result === 'not-found') {
          // Outra pessoa fechou (ou removeu) a mesa nesse meio-tempo.
          showAlert('Mesa já fechada', 'Esta mesa foi fechada em outro aparelho.');
          navigation.popToTop();
          return;
        }
        showAlert('Não foi possível fechar a mesa', 'Tente novamente em instantes.');
      } catch (err) {
        showAlert('Não foi possível fechar a mesa', 'Verifique sua conexão e tente novamente.');
      }
      setConfirming(false);
      return;
    }

    // Pagamento não aplicou de fato (mesa sumiu/fechou em outro aparelho
    // nesse meio-tempo, ou já estava toda paga) — sem isso, o botão só
    // voltava ao estado inicial em silêncio, parecendo que travou.
    if (!paymentResult.ok) {
      showAlert(
        'Pagamento não registrado',
        'Esta mesa pode ter sido fechada ou alterada em outro aparelho. Volte e confira a mesa antes de tentar de novo.'
      );
    }

    setSelected(null);
    setConfirming(false);
  };

  const handleCloseWithoutConsumption = async () => {
    setConfirming(true);
    try {
      const result = await closeTable(tableId);
      if (result === 'ok') {
        navigation.popToTop();
        return;
      }
      if (result === 'not-open' || result === 'not-found') {
        showAlert('Mesa já fechada', 'Esta mesa foi fechada em outro aparelho.');
        navigation.popToTop();
        return;
      }
      showAlert('Não foi possível fechar a mesa', 'Tente novamente em instantes.');
    } catch (err) {
      showAlert('Não foi possível fechar a mesa', 'Verifique sua conexão e tente novamente.');
    } finally {
      setConfirming(false);
      setShowNoConsumptionConfirm(false);
    }
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['left', 'right', 'bottom']}>
      <ScreenBar
        titleSize={28}
        title={`Fechar Mesa ${table.label}`}
        onClose={() => navigation.goBack()}
      />

      <ScrollView
        contentContainerStyle={[styles.content, contentStyle]}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.summaryCard}>
          <View style={styles.summaryRow}>
            <Text style={styles.summaryLabel}>Subtotal</Text>
            <Text style={styles.summaryValue}>{formatCurrency(subtotal)}</Text>
          </View>
          <View style={styles.summaryRow}>
            <Text style={styles.summaryLabel}>
              Taxa de serviço {table.serviceFeeEnabled ? '(10%)' : '(desativada)'}
            </Text>
            <Text style={styles.summaryValue}>{formatCurrency(serviceFeeAmount)}</Text>
          </View>
          <View style={[styles.summaryRow, styles.totalRow]}>
            <Text style={styles.totalLabel}>Total Geral</Text>
            <Text style={styles.totalValue}>{formatCurrency(total)}</Text>
          </View>
        </View>

        {isSplit && (
          <View style={styles.splitProgressCard}>
            <View style={styles.splitProgressHeader}>
              <Text style={styles.splitProgressTitle}>
                Pago: {paidCount} de {table.splitCount} pessoas
              </Text>
              <Text style={styles.splitProgressRemaining}>
                Restam {formatCurrency(remaining)}
              </Text>
            </View>

            <View style={styles.progressTrack}>
              <View
                style={[
                  styles.progressFill,
                  { width: `${total > 0 ? Math.min(100, (paidTotal / total) * 100) : 0}%` },
                ]}
              />
            </View>

            <View style={styles.chipsRow}>
              {Array.from({ length: table.splitCount }).map((_, index) => {
                const payment = table.payments[index];
                const meta = payment ? METHOD_META[payment.method] : null;
                return (
                  <View
                    key={index}
                    style={[
                      styles.personChip,
                      meta && { backgroundColor: `${meta.color}22`, borderColor: meta.color },
                    ]}
                  >
                    {meta ? (
                      <Ionicons name={meta.icon} size={14} color={meta.color} />
                    ) : (
                      <Text style={styles.personChipText}>{index + 1}</Text>
                    )}
                  </View>
                );
              })}
            </View>
          </View>
        )}

        {hasConsumption ? (
          <>
            <Text style={styles.sectionTitle}>
              {isSplit ? `Forma de pagamento · Pessoa ${currentPersonNumber}` : 'Forma de pagamento'}
            </Text>
            <View style={styles.paymentGrid}>
              {PAYMENT_OPTIONS.map((opt) => (
                <PaymentMethodButton
                  key={opt.method}
                  label={opt.label}
                  icon={opt.icon}
                  color={opt.color}
                  selected={selected === opt.method}
                  onPress={() => setSelected(opt.method)}
                  style={{ width: paymentButtonWidth }}
                />
              ))}
            </View>
          </>
        ) : (
          <View style={styles.noConsumptionBox}>
            <Ionicons name="information-circle-outline" size={18} color={colors.textMuted} />
            <Text style={styles.noConsumptionText}>
              Esta mesa não teve nenhum item lançado. Você pode fechá-la sem cobrança.
            </Text>
          </View>
        )}
      </ScrollView>

      <View style={[styles.footer, contentStyle]}>
        {hasConsumption ? (
          <Button
            variant="primary"
            size="lg"
            disabled={!selected || confirming}
            loading={confirming}
            icon={<Ionicons name="checkmark-circle-outline" size={20} color={colors.onSecondary} />}
            label={
              isSplit
                ? `Confirmar Pessoa ${currentPersonNumber} · ${formatCurrency(nextAmount)}`
                : `Confirmar Pagamento · ${formatCurrency(nextAmount)}`
            }
            onPress={handleConfirm}
          />
        ) : (
          <Button
            variant="primary"
            size="lg"
            disabled={confirming}
            icon={<Ionicons name="checkmark-circle-outline" size={20} color={colors.onSecondary} />}
            label="Fechar Mesa sem Cobrança"
            onPress={() => setShowNoConsumptionConfirm(true)}
          />
        )}
      </View>

      <ConfirmModal
        visible={showNoConsumptionConfirm}
        icon="checkmark-done-circle-outline"
        iconColor={colors.emerald}
        title="Fechar sem cobrança?"
        message={`A mesa ${table.label} não teve nenhum item lançado e será fechada sem nenhum pagamento.`}
        confirmLabel="Fechar mesa"
        loading={confirming}
        onConfirm={handleCloseWithoutConsumption}
        onCancel={() => setShowNoConsumptionConfirm(false)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: colors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    paddingBottom: spacing.md,
  },
  title: {
    ...typography.h2,
    color: colors.textPrimary,
  },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: shape.full,
    overflow: 'hidden',
    backgroundColor: colors.surfaceContainerHigh,
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.md,
    paddingBottom: spacing.xl,
  },
  summaryCard: {
    backgroundColor: colors.white,
    borderRadius: 22,
    padding: spacing.md,
    marginBottom: spacing.lg,
    shadowColor: '#0B1B3B',
    shadowOpacity: 0.07,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 4 },
    elevation: 2,
  },
  summaryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: spacing.xxs,
  },
  summaryLabel: {
    ...typography.body,
    color: colors.textSecondary,
  },
  summaryValue: {
    ...typography.body,
    color: colors.textPrimary,
  },
  totalRow: {
    marginTop: spacing.xs,
    paddingTop: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.outlineVariant,
  },
  totalLabel: {
    ...typography.h3,
    color: colors.textPrimary,
  },
  totalValue: {
    ...typography.h1,
    color: colors.emerald,
    textShadowColor: colors.emeraldGlow,
    textShadowRadius: 14,
    textShadowOffset: { width: 0, height: 0 },
  },
  splitProgressCard: {
    backgroundColor: colors.white,
    borderRadius: 22,
    padding: spacing.md,
    marginBottom: spacing.lg,
    gap: spacing.sm,
    shadowColor: '#0B1B3B',
    shadowOpacity: 0.07,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 4 },
    elevation: 2,
  },
  splitProgressHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  splitProgressTitle: {
    ...typography.h3,
    color: colors.textPrimary,
  },
  splitProgressRemaining: {
    ...typography.bodySm,
    color: colors.primary,
    fontFamily: font.bold,
  },
  progressTrack: {
    height: 8,
    borderRadius: shape.full,
    backgroundColor: colors.surfaceContainerHigh,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: shape.full,
    backgroundColor: colors.primary,
  },
  chipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
  personChip: {
    width: 30,
    height: 30,
    borderRadius: shape.full,
    borderWidth: 1.5,
    backgroundColor: colors.white,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#0B1B3B',
    shadowOpacity: 0.06,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 1,
  },
  personChipText: {
    ...typography.caption,
    color: colors.textMuted,
    fontFamily: font.bold,
  },
  sectionTitle: {
    ...typography.h3,
    color: colors.textPrimary,
    marginBottom: spacing.sm,
  },
  paymentGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  noConsumptionBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: colors.surfaceContainerHigh,
    borderRadius: shape.large,
    padding: spacing.md,
  },
  noConsumptionText: {
    ...typography.bodySm,
    color: colors.textSecondary,
    flex: 1,
  },
  footer: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    paddingBottom: spacing.sm,
  },
});
