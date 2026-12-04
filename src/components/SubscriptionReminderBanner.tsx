import { Ionicons } from '@expo/vector-icons';
import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, font, radius, spacing } from '../theme';
import { getMensalidadeCopy, getMensalidadeStatus, MensalidadeStatus } from '../utils/subscriptionReminder';

// Aviso de mensalidade do app: a assinatura vence todo dia 02. Fica oculto na
// maior parte do mês e só aparece na janela próxima do vencimento (ver
// getMensalidadeStatus), ganhando urgência (cor + texto) conforme a data se
// aproxima, chega ou passa.
const STATUS_STYLE: Record<
  Exclude<MensalidadeStatus, 'normal'>,
  { bg: string; border: string; iconBg: string; iconFg: string; fg: string; icon: keyof typeof Ionicons.glyphMap }
> = {
  today: { bg: colors.coralMuted, border: `${colors.coral}33`, iconBg: colors.coral, iconFg: colors.white, fg: colors.coral, icon: 'alert-circle' },
  overdue: { bg: colors.coralMuted, border: `${colors.coral}33`, iconBg: colors.coral, iconFg: colors.white, fg: colors.coral, icon: 'alert-circle' },
  upcoming: { bg: colors.sandMuted, border: `${colors.sand}33`, iconBg: colors.sand, iconFg: colors.white, fg: colors.sand, icon: 'calendar' },
};

export function SubscriptionReminderBanner() {
  const [dismissed, setDismissed] = useState(false);
  const { status, days } = getMensalidadeStatus(new Date());

  if (dismissed || status === 'normal') return null;

  const style = STATUS_STYLE[status];
  const { title, subtitle } = getMensalidadeCopy(status, days);

  return (
    <View style={[styles.card, { backgroundColor: style.bg, borderColor: style.border }]}>
      <View style={[styles.iconWrap, { backgroundColor: style.iconBg }]}>
        <Ionicons name={style.icon} size={18} color={style.iconFg} />
      </View>
      <View style={styles.textWrap}>
        <Text style={[styles.title, { color: style.fg }]} numberOfLines={1}>
          {title}
        </Text>
        <Text style={styles.subtitle} numberOfLines={2}>
          {subtitle}
        </Text>
      </View>
      <Pressable
        style={styles.closeButton}
        accessibilityLabel="Dispensar aviso de mensalidade"
        accessibilityRole="button"
        hitSlop={8}
        onPress={() => setDismissed(true)}
      >
        <Ionicons name="close" size={16} color={colors.textMuted} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderRadius: radius.lg,
    borderWidth: 1,
    paddingHorizontal: spacing.md,
    paddingVertical: 12,
    marginBottom: spacing.md,
  },
  iconWrap: {
    width: 36,
    height: 36,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  textWrap: {
    flex: 1,
  },
  title: {
    fontFamily: font.extraBold,
    fontSize: 13.5,
  },
  subtitle: {
    fontFamily: font.semiBold,
    fontSize: 11.5,
    color: colors.textSecondary,
    marginTop: 1,
    lineHeight: 15,
  },
  closeButton: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
