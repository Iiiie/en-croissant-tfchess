import { Button, Group, Modal, Stack, Textarea } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { IconCopy } from "@tabler/icons-react";
import { memo } from "react";
import { useTranslation } from "react-i18next";

function MatchReportModal({
  opened,
  onClose,
  text,
}: {
  opened: boolean;
  onClose: () => void;
  text: string;
}) {
  const { t } = useTranslation();

  const copy = async () => {
    try {
      await writeText(text);
      notifications.show({ message: t("Board.Report.Copied"), color: "green" });
    } catch (error) {
      notifications.show({
        message: `${t("Board.Report.CopyFailed")}: ${String(error)}`,
        color: "red",
      });
    }
  };

  return (
    <Modal opened={opened} onClose={onClose} title={t("Board.Action.MatchReport")} size="lg">
      <Stack>
        <Textarea minRows={20} autosize readOnly value={text} />
        <Group justify="flex-end">
          <Button leftSection={<IconCopy size="1rem" />} onClick={() => void copy()}>
            {t("Common.Copy")}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

export default memo(MatchReportModal);
