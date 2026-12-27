import { useEffect, useState } from "react";
import { get, save } from "../lib/storage";
import { icon } from "../lib/icons";

export default function HomeLike() {
  const [liked, update] = useState(false);
  useEffect(() => {
    const refresh = () => update(get("like") === "true");
    refresh();
    window.addEventListener("mint:change", refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener("mint:change", refresh);
      window.removeEventListener("storage", refresh);
    };
  }, []);
  return (
    <button
      id="like"
      aria-label="喜欢"
      aria-pressed={liked}
      onClick={() => save("like", !liked)}
      dangerouslySetInnerHTML={{ __html: icon("heart") }}
    />
  );
}
