import { Ionicons } from '@expo/vector-icons';
import { DrawerActions } from '@react-navigation/native';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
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
import { AppSwitch } from '../components/AppSwitch';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { ScreenBar } from '../components/ScreenBar';
import { useAuthStore } from '../context/useAuthStore';
import { useResponsiveContent } from '../hooks/useResponsiveContent';
import { RootStackParamList } from '../navigation/types';
import { createOrgUser, sendPasswordReset } from '../services/adminApi';
import { logAuditEvent } from '../services/auditLog';
import { setOrgUserActive, subscribeOrgUsers } from '../services/firestoreOrg';
import { colors, elevationShadow, font, shape, spacing, typography } from '../theme';
import { Role, UserProfile } from '../types';
import { confirmAlert, showAlert } from '../utils/alert';

type Props = NativeStackScreenProps<RootStackParamList, 'UserManagement'>;

const ROLE_LABEL: Record<Role, string> = { admin: 'Administrador', staff: 'Equipe' };

export function UserManagementScreen({ navigation }: Props) {
  const orgId = useAuthStore((s) => s.user?.orgId ?? null);
  const currentUid = useAuthStore((s) => s.user?.uid);
  const currentUserName = useAuthStore((s) => s.user?.displayName ?? 'Admin');
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin');
  const { contentStyle } = useResponsiveContent();

  const [users, setUsers] = useState<UserProfile[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<Role>('staff');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [resettingUid, setResettingUid] = useState<string | null>(null);

  useEffect(() => {
    if (!orgId || !isAdmin) return;
    return subscribeOrgUsers(orgId, (data) => {
      setUsers([...data].sort((a, b) => a.displayName.localeCompare(b.displayName)));
    });
  }, [orgId, isAdmin]);

  const resetForm = () => {
    setName('');
    setEmail('');
    setPassword('');
    setRole('staff');
    setError('');
  };

  const handleCreate = async () => {
    setError('');
    if (!name.trim() || !email.trim() || !password) {
      setError('Preencha nome, e-mail e senha.');
      return;
    }
    if (password.length < 6) {
      setError('A senha precisa ter ao menos 6 caracteres.');
      return;
    }
    if (!orgId || !currentUid) return;
    setSubmitting(true);
    try {
      await createOrgUser({
        orgId,
        createdByUid: currentUid,
        displayName: name.trim(),
        email: email.trim(),
        password,
        role,
      });
      resetForm();
      setShowForm(false);
      showAlert('Usuário cadastrado', `${name.trim()} já pode fazer login com o e-mail informado.`);
    } catch (err: any) {
      setError(err?.message ?? 'Não foi possível cadastrar o usuário.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResetPassword = async (user: UserProfile) => {
    if (!orgId || !currentUid) return;
    const confirmed = await confirmAlert(
      'Redefinir senha',
      `Enviar e-mail de redefinição de senha para ${user.email}?`,
      'Enviar'
    );
    if (!confirmed) return;
    setResettingUid(user.uid);
    try {
      await sendPasswordReset(user.email);
      await logAuditEvent({
        orgId,
        userId: currentUid,
        userName: currentUserName,
        type: 'password_reset_requested',
        detail: user.displayName,
      });
      showAlert('E-mail enviado', `Enviamos um link de redefinição de senha para ${user.email}.`);
    } catch (err: any) {
      showAlert('Erro', err?.message ?? 'Não foi possível enviar o e-mail de redefinição.');
    } finally {
      setResettingUid(null);
    }
  };

  const handleToggleActive = async (user: UserProfile) => {
    if (!orgId) return;
    if (user.uid === currentUid) {
      showAlert('Ação não permitida', 'Você não pode desativar sua própria conta.');
      return;
    }
    try {
      await setOrgUserActive(orgId, user.uid, !user.active);
    } catch (err) {
      showAlert('Erro', 'Não foi possível atualizar o usuário. Tente novamente.');
    }
  };

  // A tela só fica fora do alcance de quem não é admin por não aparecer no
  // menu — mas uma sessão já aberta continua montada se o papel do usuário
  // mudar em tempo real (ex.: outro admin rebaixa essa conta enquanto a tela
  // está aberta). Sem essa checagem, os handlers e o listener de usuários
  // continuavam ativos e a pessoa recém-rebaixada mantinha acesso completo.
  if (!isAdmin) {
    return (
      <SafeAreaView style={styles.safeArea} edges={['left', 'right', 'bottom']}>
        <ScreenBar
          title="Gerenciar Usuários"
          onBack={() => {
            navigation.goBack();
            navigation.dispatch(DrawerActions.openDrawer());
          }}
        />
        <View style={styles.center}>
          <EmptyState
            icon="lock-closed-outline"
            title="Acesso restrito"
            subtitle="Seu papel foi alterado. Esta área é exclusiva para administradores."
          />
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safeArea} edges={['left', 'right', 'bottom']}>
      <ScreenBar
        title="Gerenciar Usuários"
        onBack={() => {
            navigation.goBack();
            navigation.dispatch(DrawerActions.openDrawer());
          }}
      />

      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={[styles.content, contentStyle]}
          showsVerticalScrollIndicator={false}
        >
          {showForm ? (
            <View style={styles.formCard}>
              <Text style={styles.formTitle}>Novo usuário</Text>

              <Text style={styles.fieldLabel}>Nome</Text>
              <TextInput
                value={name}
                onChangeText={setName}
                placeholder="Nome completo"
                placeholderTextColor={colors.textMuted}
                style={styles.input}
              />

              <Text style={styles.fieldLabel}>E-mail</Text>
              <TextInput
                value={email}
                onChangeText={setEmail}
                placeholder="pessoa@quiosque.com"
                placeholderTextColor={colors.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="email-address"
                style={styles.input}
              />

              <Text style={styles.fieldLabel}>Senha provisória</Text>
              <TextInput
                value={password}
                onChangeText={setPassword}
                placeholder="Mínimo 6 caracteres"
                placeholderTextColor={colors.textMuted}
                secureTextEntry
                autoCapitalize="none"
                style={styles.input}
              />

              <Text style={styles.fieldLabel}>Papel</Text>
              <View style={styles.roleRow}>
                {(['staff', 'admin'] as Role[]).map((r) => (
                  <AnimatedPressable
                    key={r}
                    style={[styles.roleChip, role === r && styles.roleChipActive]}
                    stateLayerColor={role === r ? colors.white : colors.onSurface}
                    onPress={() => setRole(r)}
                  >
                    <Text style={[styles.roleChipText, role === r && styles.roleChipTextActive]}>
                      {ROLE_LABEL[r]}
                    </Text>
                  </AnimatedPressable>
                ))}
              </View>

              {error ? <Text style={styles.error}>{error}</Text> : null}

              <View style={styles.formActions}>
                <Button
                  label="Cancelar"
                  variant="ghost"
                  onPress={() => {
                    resetForm();
                    setShowForm(false);
                  }}
                  style={styles.formActionBtn}
                />
                <Button
                  label="Cadastrar"
                  variant="primary"
                  loading={submitting}
                  onPress={handleCreate}
                  style={styles.formActionBtn}
                />
              </View>
            </View>
          ) : (
            <AnimatedPressable
              style={styles.addBtn}
              stateLayerColor={colors.white}
              onPress={() => setShowForm(true)}
            >
              <Ionicons name="person-add-outline" size={19} color={colors.textInverse} />
              <Text style={styles.addBtnText}>Novo usuário</Text>
            </AnimatedPressable>
          )}

          <Text style={styles.sectionTitle}>Equipe</Text>
          {users.length === 0 ? (
            <EmptyState icon="people-outline" title="Nenhum usuário cadastrado ainda" />
          ) : (
            <View style={styles.card}>
              {users.map((user, index) => (
                <View
                  key={user.uid}
                  style={[styles.row, index === users.length - 1 && { borderBottomWidth: 0 }]}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={styles.rowName}>
                      {user.displayName}
                      {user.uid === currentUid ? ' (você)' : ''}
                    </Text>
                    <Text style={styles.rowEmail}>{user.email}</Text>
                    <View style={[styles.roleBadge, user.role === 'admin' && styles.roleBadgeAdmin]}>
                      <Text
                        style={[
                          styles.roleBadgeText,
                          user.role === 'admin' && styles.roleBadgeTextAdmin,
                        ]}
                      >
                        {ROLE_LABEL[user.role]}
                      </Text>
                    </View>
                  </View>
                  {user.uid !== currentUid && (
                    <AnimatedPressable
                      accessibilityRole="button"
                      accessibilityLabel="Redefinir senha"
                      style={styles.resetBtn}
                      stateLayerColor={colors.primary}
                      disabled={resettingUid === user.uid}
                      onPress={() => handleResetPassword(user)}
                    >
                      {resettingUid === user.uid ? (
                        <ActivityIndicator size="small" color={colors.primary} />
                      ) : (
                        <Ionicons name="key-outline" size={18} color={colors.primary} />
                      )}
                    </AnimatedPressable>
                  )}
                  <AppSwitch
                    accessibilityLabel={user.active ? 'Desativar usuário' : 'Ativar usuário'}
                    value={user.active}
                    onValueChange={() => handleToggleActive(user)}
                    disabled={user.uid === currentUid}
                  />
                </View>
              ))}
            </View>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: colors.background },
  flex: { flex: 1 },
  center: { flex: 1, justifyContent: 'center' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    paddingBottom: spacing.sm,
  },
  backBtn: {
    width: 36,
    height: 36,
    borderRadius: shape.full,
    overflow: 'hidden',
    backgroundColor: colors.surfaceContainerHigh,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    ...typography.h2,
    color: colors.textPrimary,
  },
  content: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.md,
    paddingBottom: spacing.xl,
  },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    backgroundColor: colors.primary,
    borderRadius: shape.full,
    overflow: 'hidden',
    paddingVertical: spacing.md,
    marginBottom: spacing.lg,
    shadowColor: colors.primary,
    shadowOpacity: 0.3,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
  addBtnText: {
    ...typography.h3,
    color: colors.textInverse,
  },
  formCard: {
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
  formTitle: {
    ...typography.h3,
    color: colors.textPrimary,
    marginBottom: spacing.sm,
  },
  fieldLabel: {
    fontFamily: font.semiBold,
    fontSize: 13,
    color: colors.textPrimary,
    marginBottom: 6,
  },
  input: {
    backgroundColor: colors.surfaceContainer,
    borderRadius: 16,
    paddingHorizontal: 14,
    height: 52,
    ...typography.body,
    color: colors.textPrimary,
  },
  roleRow: {
    flexDirection: 'row',
    gap: spacing.xs,
  },
  roleChip: {
    backgroundColor: colors.white,
    flex: 1,
    paddingVertical: spacing.xs,
    borderRadius: shape.full,
    overflow: 'hidden',
    alignItems: 'center',
    shadowColor: '#0B1B3B',
    shadowOpacity: 0.06,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 1,
  },
  roleChipActive: {
    backgroundColor: colors.textPrimary,
    shadowOpacity: 0,
    elevation: 0,
  },
  roleChipText: {
    ...typography.bodySm,
    color: colors.textSecondary,
  },
  roleChipTextActive: {
    color: colors.white,
    fontFamily: font.bold,
  },
  error: {
    ...typography.bodySm,
    color: colors.danger,
    marginTop: spacing.sm,
  },
  formActions: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.lg,
  },
  formActionBtn: {
    flex: 1,
  },
  sectionTitle: {
    fontFamily: font.extraBold,
    fontSize: 17,
    letterSpacing: -0.4,
    color: colors.textPrimary,
    marginBottom: spacing.sm,
  },
  card: {
    backgroundColor: colors.white,
    borderRadius: 22,
    shadowColor: '#0B1B3B',
    shadowOpacity: 0.07,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 4 },
    elevation: 2,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  rowName: {
    ...typography.bodySm,
    fontFamily: font.bold,
    color: colors.textPrimary,
  },
  rowEmail: {
    ...typography.caption,
    color: colors.textMuted,
    marginTop: 1,
  },
  roleBadge: {
    alignSelf: 'flex-start',
    marginTop: spacing.xxs,
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: shape.full,
    backgroundColor: colors.surfaceHighlight,
  },
  roleBadgeAdmin: {
    backgroundColor: colors.sandMuted,
  },
  roleBadgeText: {
    ...typography.caption,
    fontFamily: font.bold,
    color: colors.textSecondary,
  },
  roleBadgeTextAdmin: {
    color: colors.sand,
  },
  resetBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primaryMuted,
  },
});
