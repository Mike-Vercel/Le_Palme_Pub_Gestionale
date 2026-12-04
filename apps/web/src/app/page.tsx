import { redirect } from "next/navigation";

/** There is no public site: the root opens the back office, which asks to sign in first. */
export default function Home(): never {
  redirect("/admin");
}
