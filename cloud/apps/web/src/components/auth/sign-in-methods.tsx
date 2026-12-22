"use client";

import { createContext, useContext, type ReactNode } from "react";

import type { SignInMethods } from "@/lib/sign-in/config";

/** Outside the provider: what our hosted deployment offers without Google. */
const MAGIC_LINK_ONLY: SignInMethods = {
  password: false,
  magicLink: true,
  signUp: true,
  passwordReset: false,
  providers: [],
  hosted: true,
};

const SignInMethodsContext = createContext<SignInMethods>(MAGIC_LINK_ONLY);

/**
 * How this deployment signs people in, read on the server at request time
 * (`(auth)/layout.tsx`) so one image serves any configuration (decision 0034).
 */
export function SignInMethodsProvider({
  methods,
  children,
}: {
  methods: SignInMethods;
  children: ReactNode;
}) {
  return <SignInMethodsContext.Provider value={methods}>{children}</SignInMethodsContext.Provider>;
}

export function useSignInMethods(): SignInMethods {
  return useContext(SignInMethodsContext);
}
