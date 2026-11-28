"use server";

import bcrypt from "bcryptjs";
import { AuthError } from "next-auth";
import { headers } from "next/headers";
import { prisma } from "@/lib/prisma";
import { signIn } from "@/lib/auth";
import { consumeRateLimit, getVercelClientIp } from "@/lib/rate-limit";
import { signupSchema } from "@/lib/validations";

export type AuthActionState = { error?: string } | undefined;

export async function signupAction(
  _prevState: AuthActionState,
  formData: FormData
): Promise<AuthActionState> {
  const parsed = signupSchema.safeParse({
    name: formData.get("name"),
    email: formData.get("email"),
    password: formData.get("password"),
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }
  const { name, email, password } = parsed.data;

  const clientIp = getVercelClientIp(await headers());
  if (!clientIp && process.env.NODE_ENV === "production") {
    return { error: "Couldn't verify your request. Try again shortly." };
  }

  try {
    const [ipLimit, emailLimit] = await Promise.all([
      clientIp
        ? consumeRateLimit({
            scope: "auth-signup-ip",
            identifier: clientIp,
            limit: 5,
            windowMs: 60 * 60 * 1000,
          })
        : Promise.resolve(null),
      consumeRateLimit({
        scope: "auth-signup-email",
        identifier: email,
        limit: 3,
        windowMs: 60 * 60 * 1000,
      }),
    ]);
    if (ipLimit?.allowed === false || !emailLimit.allowed) {
      return { error: "Too many account creation attempts. Try again later." };
    }
  } catch (error) {
    console.error("[signupAction.rateLimit]", error);
    return { error: "Couldn't create your account at this time. Try again shortly." };
  }

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    return { error: "An account with that email already exists" };
  }

  const passwordHash = await bcrypt.hash(password, 12);
  await prisma.user.create({ data: { name, email, passwordHash } });

  try {
    await signIn("credentials", { email, password, redirectTo: "/job-applications" });
  } catch (error) {
    if (error instanceof AuthError) {
      return { error: "Account created, but sign-in failed — try logging in." };
    }
    throw error;
  }
}
