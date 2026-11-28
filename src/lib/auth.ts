import NextAuth, { CredentialsSignin } from "next-auth";
import Credentials from "next-auth/providers/credentials";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { consumeRateLimit, getVercelClientIp } from "@/lib/rate-limit";

class RateLimitedSignin extends CredentialsSignin {
  code = "too-many-attempts";
}

class ClientIpUnavailableSignin extends CredentialsSignin {
  code = "ip-unavailable";
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  session: { strategy: "jwt" },
  pages: {
    signIn: "/login",
  },
  providers: [
    Credentials({
      credentials: {
        email: {},
        password: {},
      },
      authorize: async (credentials, request) => {
        const email = credentials?.email;
        const password = credentials?.password;
        if (typeof email !== "string" || typeof password !== "string") {
          return null;
        }

        const normalizedEmail = email.trim().toLowerCase();
        if (!normalizedEmail) return null;

        const clientIp = getVercelClientIp(request.headers);
        if (!clientIp && process.env.NODE_ENV === "production") {
          throw new ClientIpUnavailableSignin();
        }

        try {
          const [ipLimit, emailLimit] = await Promise.all([
            clientIp
              ? consumeRateLimit({
                  scope: "auth-login-ip",
                  identifier: clientIp,
                  limit: 10,
                  windowMs: 15 * 60 * 1000,
                })
              : Promise.resolve(null),
            consumeRateLimit({
              scope: "auth-login-email",
              identifier: normalizedEmail,
              limit: 5,
              windowMs: 15 * 60 * 1000,
            }),
          ]);
          if (ipLimit?.allowed === false || !emailLimit.allowed) {
            throw new RateLimitedSignin();
          }
        } catch (error) {
          if (error instanceof RateLimitedSignin) throw error;
          console.error("[auth.rateLimit]", error);
          throw error;
        }

        const user = await prisma.user.findUnique({
          where: { email: normalizedEmail },
        });
        if (!user) return null;

        const valid = await bcrypt.compare(password, user.passwordHash);
        if (!valid) return null;

        return { id: user.id, email: user.email, name: user.name };
      },
    }),
  ],
  callbacks: {
    jwt: async ({ token, user }) => {
      if (user) token.id = user.id;
      return token;
    },
    session: async ({ session, token }) => {
      if (session.user) session.user.id = token.id as string;
      return session;
    },
  },
});
