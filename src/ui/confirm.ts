import { AlertDialog } from "nsh/base";
import { t } from "nsh/i18n";

/** 做撤不回来的事之前，用系统弹窗问一句。返回用户同没同意。 */
export async function confirmDestructive(question: { title: string; body: string; action: string }): Promise<boolean> {
  const { action } = await AlertDialog.show({
    title: question.title,
    description: question.body,
    actions: [
      { label: t("action.cancel"), role: "cancel", id: "cancel" },
      { label: question.action, role: "destructive", id: "go" },
    ],
  });
  return action === "go";
}
