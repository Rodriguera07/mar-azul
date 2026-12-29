import { Ionicons } from '@expo/vector-icons';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useEffect, useMemo, useState } from 'react';
import {
  FlatList,
  Image,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AnimatedPressable } from '../components/AnimatedPressable';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { MissingTable } from '../components/MissingTable';
import { ScreenBar } from '../components/ScreenBar';
import { CATEGORY_ICONS, CATEGORY_LABELS } from '../data/menu';
import { usePosStore } from '../context/usePosStore';
import { useCriticalFlow } from '../hooks/useCriticalFlow';
import { useResponsiveContent } from '../hooks/useResponsiveContent';
import { RootStackParamList } from '../navigation/types';
import { dashboardPalette } from '../theme/dashboardPalette';
import { colors, elevationShadow, font, shape, spacing, typography } from '../theme';
import { MenuCategory, MenuItem } from '../types';
import { showAlert } from '../utils/alert';
import { formatCurrency } from '../utils/format';

type Props = NativeStackScreenProps<RootStackParamList, 'AddItems'>;
type CategoryFilter = MenuCategory | 'all';

const CATEGORIES: CategoryFilter[] = ['all', 'bebidas', 'drinks', 'doses', 'porcoes', 'pasteis'];

const ACCENT_MAP: Record<string, string> = {
  á: 'a', à: 'a', â: 'a', ã: 'a',
  é: 'e', ê: 'e',
  í: 'i',
  ó: 'o', ô: 'o', õ: 'o',
  ú: 'u', ü: 'u',
  ç: 'c',
};

function normalize(text: string): string {
  return text
    .toLowerCase()
    .split('')
    .map((char) => ACCENT_MAP[char] ?? char)
    .join('');
}

export function AddItemsScreen({ navigation, route }: Props) {
  useCriticalFlow();
  // `route.params` pode vir vazio (tela reaberta sem parâmetros): sem este
  // cuidado, a desestruturação lançava erro e a tela ficava em branco.
  const tableId = route.params?.tableId ?? '';
  const [activeCategory, setActiveCategory] = useState<CategoryFilter>('all');
  const [search, setSearch] = useState('');
  const { contentStyle } = useResponsiveContent();

  const table = usePosStore((s) => s.tables.find((t) => t.id === tableId));
  const menuItems = usePosStore((s) => s.menuItems);
  const addItem = usePosStore((s) => s.addItem);
  const incrementItem = usePosStore((s) => s.incrementItem);
  const decrementItem = usePosStore((s) => s.decrementItem);
  const removeItem = usePosStore((s) => s.removeItem);

  const filteredItems = useMemo(() => {
    const query = normalize(search.trim());
    return menuItems.filter((m) => {
      const matchesCategory = activeCategory === 'all' || m.category === activeCategory;
      const matchesSearch = query.length === 0 || normalize(m.name).includes(query);
      return matchesCategory && matchesSearch;
    });
  }, [menuItems, activeCategory, search]);

  // Conta dividida com pagamento já em andamento: lançar/alterar item agora
  // desequilibraria o valor por pessoa de quem ainda vai pagar (mesma trava
  // de usePosStore). Se isso acontecer enquanto a tela já está aberta (outro
  // aparelho registrou o primeiro pagamento nesse meio-tempo), volta sozinho
  // em vez de deixar os botões ali sem fazer nada.
  const itemsLocked = !!table && table.splitEnabled && table.payments.length > 0;

  useEffect(() => {
    if (!itemsLocked) return;
    showAlert(
      'Conta dividida em andamento',
      'Não dá para alterar itens com pagamentos já em andamento na divisão da conta.'
    );
    navigation.goBack();
  }, [itemsLocked]);

  const totalItemsInCart = table?.items.reduce((sum, i) => sum + i.quantity, 0) ?? 0;

  const getOrderItem = (menuItem: MenuItem) =>
    table?.items.find((i) => i.menuItemId === menuItem.id);

  const renderItem = ({ item }: { item: MenuItem }) => {
    const orderItem = getOrderItem(item);
    return (
      <View style={styles.itemCard}>
        {item.image ? (
          <Image source={item.image} style={styles.itemThumb} />
        ) : (
          <View style={styles.itemIconWrap}>
            <Ionicons name={CATEGORY_ICONS[item.category]} size={18} color={colors.primary} />
          </View>
        )}
        <View style={{ flex: 1 }}>
          <Text style={styles.itemName}>{item.name}</Text>
          {item.description ? <Text style={styles.itemDesc}>{item.description}</Text> : null}
          <Text style={styles.itemPrice}>{formatCurrency(item.price)}</Text>
        </View>

        {orderItem ? (
          <View style={styles.stepper}>
            <AnimatedPressable
              style={styles.stepBtn}
              stateLayerColor={orderItem.quantity === 1 ? colors.danger : colors.onSurface}
              accessibilityLabel={`Diminuir quantidade de ${item.name}`}
              disabled={itemsLocked}
              onPress={() =>
                orderItem.quantity === 1
                  ? removeItem(tableId, orderItem.id)
                  : decrementItem(tableId, orderItem.id)
              }
            >
              <Ionicons
                name={orderItem.quantity === 1 ? 'trash-outline' : 'remove'}
                size={16}
                color={orderItem.quantity === 1 ? colors.danger : colors.textPrimary}
              />
            </AnimatedPressable>
            <Text style={styles.qty}>{orderItem.quantity}</Text>
            <AnimatedPressable
              style={styles.stepBtn}
              stateLayerColor={colors.onSurface}
              accessibilityLabel={`Aumentar quantidade de ${item.name}`}
              disabled={itemsLocked}
              onPress={() => incrementItem(tableId, orderItem.id)}
            >
              <Ionicons name="add" size={16} color={colors.textPrimary} />
            </AnimatedPressable>
          </View>
        ) : (
          <AnimatedPressable
            style={styles.addBtn}
            disabled={itemsLocked}
            stateLayerColor={colors.white}
            accessibilityLabel={`Adicionar ${item.name}`}
            onPress={() => addItem(tableId, item, 1)}
          >
            <Ionicons name="add" size={20} color={colors.textInverse} />
          </AnimatedPressable>
        )}
      </View>
    );
  };

  if (!table) return <MissingTable onBack={() => navigation.goBack()} />;

  return (
    <SafeAreaView style={styles.safeArea} edges={['left', 'right', 'bottom']}>
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScreenBar
        title="Adicionar Itens"
        subtitle={`Mesa ${table.label}`}
        subtitleSize={20}
        onClose={() => navigation.goBack()}
      />

      <View style={[styles.searchWrap, contentStyle]}>
        <Ionicons name="search-outline" size={18} color={colors.textMuted} />
        <TextInput
          value={search}
          onChangeText={setSearch}
          placeholder="Buscar item do cardápio..."
          placeholderTextColor={colors.textMuted}
          style={styles.searchInput}
          autoCorrect={false}
        />
        {search.length > 0 && (
          <AnimatedPressable onPress={() => setSearch('')} accessibilityLabel="Limpar busca">
            <Ionicons name="close-circle" size={18} color={colors.textMuted} />
          </AnimatedPressable>
        )}
      </View>

      <View style={[styles.categorySection, contentStyle]}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.categoryRow}
        >
          {CATEGORIES.map((cat) => {
            const label = cat === 'all' ? 'Todas' : CATEGORY_LABELS[cat];
            const active = activeCategory === cat;
            return (
              <AnimatedPressable
                key={cat}
                style={[styles.categoryChip, active && styles.categoryChipActive]}
                stateLayerColor={active ? colors.white : colors.onSurface}
                onPress={() => setActiveCategory(cat)}
              >
                {cat !== 'all' && (
                  <Ionicons
                    name={CATEGORY_ICONS[cat]}
                    size={14}
                    color={active ? colors.white : colors.textSecondary}
                  />
                )}
                <Text
                  style={[styles.categoryChipText, active && styles.categoryChipTextActive]}
                  numberOfLines={1}
                >
                  {label}
                </Text>
              </AnimatedPressable>
            );
          })}
        </ScrollView>
      </View>

      {filteredItems.length === 0 ? (
        <EmptyState
          icon="search-outline"
          title="Nenhum item encontrado"
          subtitle="Tente buscar por outro nome ou trocar a categoria."
        />
      ) : (
        <FlatList
          data={filteredItems}
          keyExtractor={(item) => item.id}
          renderItem={renderItem}
          contentContainerStyle={[styles.list, contentStyle]}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        />
      )}

      <View style={[styles.footer, contentStyle]}>
        <Button
          label={`Concluir${totalItemsInCart > 0 ? ` (${totalItemsInCart} itens)` : ''}`}
          size="lg"
          variant="primary"
          onPress={() => navigation.goBack()}
        />
      </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: colors.background },
  flex: { flex: 1 },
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
  subtitle: {
    ...typography.bodySm,
    color: colors.textMuted,
    marginTop: 1,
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
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.white,
    borderRadius: 16,
    marginHorizontal: spacing.lg,
    marginTop: spacing.md,
    paddingHorizontal: spacing.md,
    height: 48,
    gap: spacing.xs,
    marginBottom: spacing.sm,
    shadowColor: '#0B1B3B',
    shadowOpacity: 0.06,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 3 },
    elevation: 1,
  },
  searchInput: {
    flex: 1,
    ...typography.body,
    color: colors.textPrimary,
    height: '100%',
  },
  categorySection: {
    marginBottom: spacing.sm,
  },
  categoryRow: {
    paddingHorizontal: spacing.lg,
    gap: spacing.xs,
    paddingTop: spacing.xs,
    paddingBottom: spacing.md,
  },
  categoryChip: {
    flexDirection: 'row',
    flexShrink: 0,
    minHeight: 36,
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.md,
    borderRadius: shape.full,
    overflow: 'hidden',
    backgroundColor: colors.surfaceContainerLow,
    borderWidth: 1,
    borderColor: colors.outlineVariant,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  categoryChipActive: {
    backgroundColor: dashboardPalette.ink900,
    borderColor: dashboardPalette.ink900,
  },
  categoryChipText: {
    ...typography.bodySm,
    fontFamily: font.semiBold,
    color: colors.textPrimary,
  },
  categoryChipTextActive: {
    color: colors.white,
  },
  list: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    paddingBottom: spacing.xl,
    gap: spacing.sm,
  },
  itemCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surfaceContainerLow,
    borderRadius: shape.large,
    padding: spacing.md,
    gap: spacing.sm,
    ...elevationShadow(1),
  },
  itemIconWrap: {
    width: 36,
    height: 36,
    borderRadius: shape.medium,
    backgroundColor: colors.primaryMuted,
    alignItems: 'center',
    justifyContent: 'center',
  },
  itemThumb: {
    width: 48,
    height: 48,
    borderRadius: shape.medium,
    backgroundColor: colors.surfaceContainerHigh,
  },
  itemName: {
    ...typography.h3,
    color: colors.textPrimary,
  },
  itemDesc: {
    ...typography.caption,
    color: colors.textMuted,
    marginTop: 1,
  },
  itemPrice: {
    ...typography.body,
    color: colors.textPrimary,
    marginTop: 4,
    fontFamily: font.bold,
  },
  addBtn: {
    width: 36,
    height: 36,
    borderRadius: shape.full,
    overflow: 'hidden',
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: colors.primary,
    shadowOpacity: 0.4,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
    elevation: 3,
  },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surfaceContainerHigh,
    borderRadius: shape.full,
    overflow: 'hidden',
  },
  stepBtn: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  qty: {
    ...typography.h3,
    color: colors.textPrimary,
    minWidth: 22,
    textAlign: 'center',
  },
  footer: {
    padding: spacing.lg,
    borderTopWidth: 1,
    borderTopColor: colors.outlineVariant,
  },
});
