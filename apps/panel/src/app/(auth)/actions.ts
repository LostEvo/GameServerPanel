"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { emailSchema, passwordSchema, usernameSchema } from "@gsp/shared";
import { formString, type ActionState } from "@/lib/action-state";
import { logActivity } from "@/server/activity";
import { INVITE_COOKIE } from "@/server/auth/cookies";
import { safeRedirectTarget } from "@/server/auth/guards";
import { DISCORD_PROVIDER, authSignIn } from "@/server/auth/nextauth";
import { destroyCurrentSession, getCurrentSession } from "@/server/auth/session";
import { secureCookies } from "@/server/env";
import { getRequestMeta } from "@/server/request";
import {
  confirmEmailToken,
  loginWithPassword,
  registerWithPassword,
  requestPasswordReset,
  resetPasswordWithToken,
  sendVerificationMail,
  verifyTwoFactorLogin,
} from "@/server/services/auth";
import { parseInput } from "@/server/validation";

const loginSchema = z.object({
  identifier: z.string().trim().min(1).max(191),
  password: z.string().min(1).max(256),
});

export async function loginAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const t = await getTranslations("auth.login");
  const parsed = await parseInput(loginSchema, {
    identifier: formString(formData, "identifier"),
    password: formString(formData, "password"),
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  const next = safeRedirectTarget(formString(formData, "next"));
  const result = await loginWithPassword(parsed.data.identifier, parsed.data.password);
  switch (result.status) {
    case "ok":
      return redirect(next);
    case "two_factor":
      return redirect(`/login/two-factor?next=${encodeURIComponent(next)}`);
    case "invalid":
      return { status: "error", message: t("errors.invalid") };
    case "suspended":
      return { status: "error", message: t("errors.suspended") };
    case "rate_limited":
      return {
        status: "error",
        message: t("errors.rateLimited", { minutes: Math.max(1, Math.ceil(result.retryAfterSeconds / 60)) }),
      };
  }
}

export async function twoFactorAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const t = await getTranslations("auth.twoFactor");
  const code = formString(formData, "code").trim();
  if (code.length === 0) {
    return { status: "error", fieldErrors: { code: t("errors.required") } };
  }
  const result = await verifyTwoFactorLogin(code);
  switch (result) {
    case "ok":
      return redirect(safeRedirectTarget(formString(formData, "next")));
    case "no_session":
      return redirect("/login");
    case "rate_limited":
      return { status: "error", message: t("errors.rateLimited") };
    case "invalid":
      return { status: "error", fieldErrors: { code: t("errors.invalid") } };
  }
}

/** Startet den Discord-Login; eine Einladung wird für die Registrierung in einem kurzlebigen Cookie gemerkt. */
export async function discordSignInAction(formData: FormData): Promise<void> {
  const invite = formString(formData, "invite");
  if (invite) {
    const cookieStore = await cookies();
    cookieStore.set(INVITE_COOKIE, invite, {
      httpOnly: true,
      sameSite: "lax",
      secure: secureCookies(),
      path: "/",
      maxAge: 30 * 60,
    });
  }
  await authSignIn(DISCORD_PROVIDER, { redirectTo: safeRedirectTarget(formString(formData, "next")) });
}

const registerSchema = z
  .object({
    username: usernameSchema,
    email: emailSchema,
    password: passwordSchema,
    passwordConfirm: z.string(),
  })
  .refine((value) => value.password === value.passwordConfirm, {
    path: ["passwordConfirm"],
    error: "validation.passwordMismatch",
  });

export async function registerAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const t = await getTranslations("auth.register");
  const parsed = await parseInput(registerSchema, {
    username: formString(formData, "username"),
    email: formString(formData, "email"),
    password: formString(formData, "password"),
    passwordConfirm: formString(formData, "passwordConfirm"),
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  const result = await registerWithPassword({
    username: parsed.data.username,
    email: parsed.data.email,
    password: parsed.data.password,
    inviteCode: formString(formData, "invite") || null,
  });
  switch (result.status) {
    case "ok":
      return redirect(result.verificationSent ? "/verify-email" : "/");
    case "taken":
      return {
        status: "error",
        fieldErrors: {
          [result.field]: t(result.field === "email" ? "errors.emailTaken" : "errors.usernameTaken"),
        },
      };
    case "rate_limited":
      return { status: "error", message: t("errors.rateLimited") };
    case "denied":
      return { status: "error", message: t(`errors.${result.reason}`) };
  }
}

export async function forgotPasswordAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const t = await getTranslations("auth.forgot");
  const parsed = await parseInput(z.object({ email: emailSchema }), { email: formString(formData, "email") });
  if (!parsed.ok) {
    return parsed.state;
  }
  const result = await requestPasswordReset(parsed.data.email);
  switch (result) {
    case "sent":
      return { status: "success", message: t("sent") };
    case "rate_limited":
      return { status: "error", message: t("errors.rateLimited") };
    case "mail_disabled":
      return { status: "error", message: t("errors.mailDisabled") };
  }
}

const resetSchema = z
  .object({ token: z.string().min(1).max(128), password: passwordSchema, passwordConfirm: z.string() })
  .refine((value) => value.password === value.passwordConfirm, {
    path: ["passwordConfirm"],
    error: "validation.passwordMismatch",
  });

export async function resetPasswordAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const t = await getTranslations("auth.reset");
  const parsed = await parseInput(resetSchema, {
    token: formString(formData, "token"),
    password: formString(formData, "password"),
    passwordConfirm: formString(formData, "passwordConfirm"),
  });
  if (!parsed.ok) {
    return parsed.state;
  }
  const result = await resetPasswordWithToken(parsed.data.token, parsed.data.password);
  if (result === "invalid") {
    return { status: "error", message: t("errors.invalid") };
  }
  redirect("/login?reset=1");
}

export async function resendVerificationAction(_state: ActionState): Promise<ActionState> {
  const t = await getTranslations("auth.verify");
  const current = await getCurrentSession();
  if (!current) {
    redirect("/login");
  }
  if (current.user.emailVerifiedAt) {
    redirect("/");
  }
  const sent = await sendVerificationMail(current.user);
  return sent
    ? { status: "success", message: t("resent") }
    : { status: "error", message: t("errors.sendFailed") };
}

export async function confirmEmailAction(_state: ActionState, formData: FormData): Promise<ActionState> {
  const t = await getTranslations("auth.verify");
  const result = await confirmEmailToken(formString(formData, "token"));
  switch (result) {
    case "verified":
      return { status: "success", message: t("verified") };
    case "changed":
      return { status: "success", message: t("changed") };
    case "taken":
      return { status: "error", message: t("errors.taken") };
    case "invalid":
      return { status: "error", message: t("errors.invalid") };
  }
}

export async function logoutAction(): Promise<void> {
  const current = await getCurrentSession();
  if (current) {
    const meta = await getRequestMeta();
    await logActivity({ event: "auth:logout", actorId: current.user.id, ip: meta.ip });
  }
  await destroyCurrentSession();
  redirect("/login");
}
