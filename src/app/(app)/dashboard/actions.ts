"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { signOut, SESSION_COOKIE } from "@/lib/auth";

export async function signout() {
  // Destroy the session row, then drop the cookie. Doing only the second
  // would leave a live session behind that any copy of the token could reuse.
  const store = await cookies();
  await signOut(store.get(SESSION_COOKIE)?.value);
  store.delete(SESSION_COOKIE);
  revalidatePath("/", "layout");
  redirect("/login");
}
