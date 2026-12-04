import { Ionicons } from '@expo/vector-icons';
import { DrawerActions } from '@react-navigation/native';
import React, { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AnimatedPressable } from '../components/AnimatedPressable';
import { BrandHeader } from '../components/BrandHeader';
import { DateField } from '../components/DateField';
import { EmptyState } from '../components/EmptyState';
import { useAuthStore } from '../context/useAuthStore';
import { useClosedSalesRange } from '../hooks/useClosedSalesRange';
import { useResponsiveContent } from '../hooks/useResponsiveContent';
import { TabScreenProps } from '../navigation/types';
import { colors, elevationShadow, font, shape, spacing, typography } from '../theme';
import { dashboardPalette } from '../theme/dashboardPalette';
import { PaymentMethod } from '../types';
import { formatCurrency } from '../utils/format';
import { getPeriodReport } from '../utils/reports';

type Props = TabScreenProps<'Relatorios'>;

type PeriodPreset = '7d' | '15d' | '30d' | 'custom';

const PRESETS: { key: PeriodPreset; label: string; days?: number }[] = [
  { key: '7d', label: 'Semanal', days: 7 },
  { key: '15d', label: 'Quinzenal', days: 15 },
  { key: '30d', label: 'Mensal', days: 30 },
  { key: 'custom', label: 'Personalizado' },
];

const PAYMENT_LABELS: Record<PaymentMethod, { label: string; color: string }> = {
  pix: { label: 'PIX', color: colors.pix },
  dinheiro: { label: 'Dinheiro', color: colors.cash },
  debito: { label: 'Débito', color: colors.debit },
  credito: { label: 'Crédito', color: colors.credit },
};

function subDays(date: Date, days: number) {
  const d = new Date(date);
  d.setDate(d.getDate() - days);
  return d;
}

function formatShortRange(start: Date, end: Date) {
  const sameMonth = start.getMonth() === end.getMonth() && start.getFullYear() === end.getFullYear();
  const endLabel = end.toLocaleDateString('pt-BR', { day: 'numeric', month: 'long' });
  if (sameMonth) return `${start.getDate()} – ${endLabel}`;
  const startLabel = start.toLocaleDateString('pt-BR', { day: 'numeric', month: 'long' });
  return `${startLabel} – ${endLabel}`;
}

export function ReportsScreen({ navigation }: Props) {
  const orgId = useAuthStore((s) => s.user?.orgId ?? null);
  const { contentStyle } = useResponsiveContent();

  const [preset, setPreset] = useState<PeriodPreset>('7d');
  const [startDate, setStartDate] = useState(subDays(new Date(), 6));
  const [endDate, setEndDate] = useState(new Date());

  const range = useMemo(() => {
    if (preset === 'custom') return { start: startDate, end: endDate };
    const days = PRESETS.find((p) => p.key === preset)?.days ?? 7;
    return { start: subDays(new Date(), days - 1), end: new Date() };
  }, [preset, startDate, endDate]);

  const { sales } = useClosedSalesRange(orgId, range.start, range.end);

  const report = useMemo(() => getPeriodReport(sales, range.start, range.end), [sales, range]);

  const topMax = report.topItems[0]?.quantity ?? 1;
  const avgPerSale = report.salesCount > 0 ? report.totalRevenue / report.salesCount : 0;

  const handleSelectPreset = (key: PeriodPreset) => {
    setPreset(key);
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['left', 'right']}>

      <ScrollView showsVerticalScrollIndicator={false}>
        <BrandHeader bottomSpace={64}>
          <View style={styles.header}>
            <AnimatedPressable
              onPress={() => navigation.dispatch(DrawerActions.openDrawer())}
              style={styles.backBtn}
              stateLayerColor={colors.white}
              accessibilityLabel="Abrir menu"
            >
              <Ionicons name="menu" size={21} color={colors.white} />
            </AnimatedPressable>
            <View style={styles.headerTitleWrap}>
              <Text style={styles.title}>Relatórios</Text>
              <Text style={styles.subtitle}>{formatShortRange(range.start, range.end)}</Text>
            </View>
          </View>

          <View style={styles.presetRow}>
            {PRESETS.map((p) => (
              <AnimatedPressable
                key={p.key}
                style={[styles.presetChip, preset === p.key && styles.presetChipActive]}
                stateLayerColor={preset === p.key ? colors.white : colors.onSurface}
                onPress={() => handleSelectPreset(p.key)}
              >
                <Text style={[styles.presetText, preset === p.key && styles.presetTextActive]}>
                  {p.label}
                </Text>
              </AnimatedPressable>
            ))}
          </View>
        </BrandHeader>

        <View style={[styles.content, contentStyle]}>
        {preset === 'custom' && (
          <View style={styles.dateRow}>
            <DateField value={startDate} onChange={setStartDate} maximumDate={endDate} />
            <Ionicons name="arrow-forward" size={13} color={colors.textMuted} />
            <DateField value={endDate} onChange={setEndDate} minimumDate={startDate} maximumDate={new Date()} />
          </View>
        )}

        <View style={[styles.receipt, preset === 'custom' && { marginTop: spacing.md }]}>
          <Text style={styles.receiptLabel}>Faturamento do período</Text>
          <Text style={styles.receiptValue}>{formatCurrency(report.totalRevenue)}</Text>
          <View style={styles.receiptBadgeRow}>
            <View style={styles.receiptChip}>
              <Text style={styles.receiptBadgeText}>{report.salesCount} mesas fechadas</Text>
            </View>
            <View style={styles.receiptChip}>
              <Text style={styles.receiptBadgeText}>{formatCurrency(avgPerSale)} por mesa</Text>
            </View>
          </View>
        </View>

        <Text style={styles.sectionTitle}>Como o caixa entrou</Text>
        <View style={styles.stackedBar}>
          {(Object.keys(PAYMENT_LABELS) as PaymentMethod[]).map((method) => {
            const amount = report.paymentBreakdown[method];
            const pct = report.totalRevenue > 0 ? (amount / report.totalRevenue) * 100 : 0;
            if (pct <= 0) return null;
            return (
              <View
                key={method}
                style={{ flex: pct, backgroundColor: PAYMENT_LABELS[method].color }}
              />
            );
          })}
        </View>
        <View style={styles.paymentCard}>
          {(Object.keys(PAYMENT_LABELS) as PaymentMethod[]).map((method, index, arr) => {
            const info = PAYMENT_LABELS[method];
            const amount = report.paymentBreakdown[method];
            const pct = report.totalRevenue > 0 ? Math.round((amount / report.totalRevenue) * 100) : 0;
            return (
              <View
                key={method}
                style={[styles.paymentRow, index === arr.length - 1 && { borderBottomWidth: 0 }]}
              >
                <View style={[styles.paymentDot, { backgroundColor: info.color }]} />
                <Text style={styles.paymentLabel}>{info.label}</Text>
                <Text style={styles.paymentPct}>{pct}%</Text>
                <Text style={styles.paymentValue}>{formatCurrency(amount)}</Text>
              </View>
            );
          })}
        </View>

        <Text style={styles.sectionTitle}>Itens mais vendidos</Text>
        {report.topItems.length === 0 ? (
          <EmptyState icon="stats-chart-outline" title="Sem vendas no período" />
        ) : (
          <View style={styles.topItemsCard}>
            {report.topItems.map((item, index) => {
              const pct = Math.max(4, Math.round((item.quantity / topMax) * 100));
              return (
                <View key={item.menuItemId}>
                  <View style={styles.topItemTopLine}>
                    <Text style={styles.topItemRank}>{String(index + 1).padStart(2, '0')}</Text>
                    <Text style={styles.topItemName} numberOfLines={1}>
                      {item.name}
                    </Text>
                    <Text style={styles.topItemRevenue}>{formatCurrency(item.revenue)}</Text>
                  </View>
                  <View style={styles.topItemBarTrack}>
                    <View style={[styles.topItemBarFill, { width: `${pct}%` }]} />
                  </View>
                  <Text style={styles.topItemUnits}>{item.quantity} unidades</Text>
                </View>
              );
            })}
          </View>
        )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: colors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  backBtn: {
    width: 42,
    height: 42,
    borderRadius: shape.full,
    overflow: 'hidden',
    backgroundColor: 'rgba(255,255,255,0.20)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitleWrap: {
    flex: 1,
  },
  title: {
    fontFamily: font.extraBold,
    fontSize: 24,
    letterSpacing: -0.9,
    color: colors.white,
  },
  subtitle: {
    fontFamily: font.medium,
    fontSize: 12.5,
    color: 'rgba(255,255,255,0.85)',
    marginTop: 1,
  },
  presetRow: {
    flexDirection: 'row',
    gap: spacing.xs,
    marginTop: spacing.md,
  },
  presetChip: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: shape.full,
    overflow: 'hidden',
    backgroundColor: 'rgba(255,255,255,0.20)',
    alignItems: 'center',
  },
  presetChipActive: {
    backgroundColor: colors.white,
  },
  presetText: {
    fontFamily: font.semiBold,
    fontSize: 12.5,
    color: 'rgba(255,255,255,0.92)',
  },
  presetTextActive: {
    color: dashboardPalette.brand,
    fontFamily: font.extraBold,
  },
  dateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginTop: -46,
    padding: spacing.md,
    backgroundColor: colors.white,
    borderRadius: 20,
    ...elevationShadow(1),
  },
  content: {
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.xl,
  },
  receipt: {
    backgroundColor: colors.white,
    borderRadius: 24,
    padding: spacing.lg,
    marginTop: -42,
    ...elevationShadow(1),
  },
  receiptLabel: {
    fontFamily: font.medium,
    fontSize: 13,
    color: colors.textSecondary,
  },
  receiptValue: {
    fontFamily: font.bold,
    fontSize: 38,
    letterSpacing: -1.4,
    color: colors.textPrimary,
    marginTop: 6,
  },
  receiptBadgeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.xs,
    marginTop: spacing.sm,
  },
  receiptBadgeText: {
    fontFamily: font.semiBold,
    fontSize: 12,
    color: colors.textPrimary,
  },
  receiptChip: {
    backgroundColor: colors.surfaceContainer,
    borderRadius: shape.full,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  sectionTitle: {
    ...typography.h3,
    fontFamily: font.extraBold,
    color: colors.textPrimary,
    marginTop: spacing.xl,
    marginBottom: spacing.sm,
  },
  stackedBar: {
    flexDirection: 'row',
    height: 12,
    borderRadius: shape.extraSmall,
    overflow: 'hidden',
    gap: 2,
  },
  paymentCard: {
    backgroundColor: colors.white,
    borderRadius: shape.large,
    paddingHorizontal: spacing.sm,
    marginTop: spacing.sm,
    ...elevationShadow(1),
  },
  paymentRow: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 46,
    gap: spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.outlineVariant,
  },
  paymentDot: {
    width: 8,
    height: 8,
    borderRadius: 2,
  },
  paymentLabel: {
    ...typography.bodySm,
    color: colors.textPrimary,
    flex: 1,
  },
  paymentPct: {
    ...typography.caption,
    fontFamily: font.bold,
    color: colors.textMuted,
    width: 40,
    textAlign: 'right',
  },
  paymentValue: {
    ...typography.bodySm,
    fontFamily: font.extraBold,
    color: colors.textPrimary,
    minWidth: 92,
    textAlign: 'right',
  },
  topItemsCard: {
    gap: spacing.md,
  },
  topItemTopLine: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: spacing.sm,
    marginBottom: 7,
  },
  topItemRank: {
    ...typography.caption,
    fontFamily: font.extraBold,
    color: dashboardPalette.brand,
  },
  topItemName: {
    ...typography.bodySm,
    fontFamily: font.bold,
    color: colors.textPrimary,
    flex: 1,
  },
  topItemRevenue: {
    ...typography.bodySm,
    fontFamily: font.extraBold,
    color: colors.textPrimary,
  },
  topItemBarTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.surfaceContainerHigh,
    overflow: 'hidden',
  },
  topItemBarFill: {
    height: '100%',
    borderRadius: 3,
    backgroundColor: dashboardPalette.brand,
  },
  topItemUnits: {
    ...typography.caption,
    color: colors.textMuted,
    marginTop: 4,
  },
});
