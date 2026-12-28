-- Đổi định danh workflow tiếng Việt không dấu sang tiếng Anh (docs/ke-hoach-doi-ten-dinh-danh.md mục 2.4). Chạy lại nhiều lần vẫn ra cùng kết quả.
-- Không đổi được cột niêm phong (input, output, state, draft_pins, run.input): mã đọc các cột đó nhận cả tên cũ (workflow-legacy.ts).
CREATE OR REPLACE FUNCTION aris_tmp_wf_port(kind text, port text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN port IS NULL THEN NULL
    WHEN kind = 'wait.approval' THEN CASE
      WHEN port = 'duyet' THEN 'approve' WHEN port = 'tu_choi' THEN 'reject' WHEN port = 'lua_chon' THEN 'choice'
      WHEN port ~ '^lua_chon_[0-9]+$' THEN 'choice_' || substr(port, 10) ELSE port END
    WHEN kind = 'logic.switch' THEN CASE port WHEN 'khac' THEN 'other' ELSE port END
    WHEN kind = 'ai.classify' THEN CASE port WHEN 'khac' THEN 'other' WHEN 'khong_chac' THEN 'unsure' ELSE port END
    WHEN kind = 'flow.parallel' THEN CASE port WHEN 'loi' THEN 'error' ELSE port END
    ELSE coalesce('{"tiep":"next","xong":"done","loi":"error","dung":"true","sai":"false","khac":"other","khong_chac":"unsure","da_bam":"clicked","het_han":"expired","co_tra_loi":"replied","thay":"found","khong_thay":"not_found","co_loi":"has_errors"}'::jsonb ->> port, port)
  END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION aris_tmp_wf_codes() RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT '{"BIEN_THIEU":"VAR_MISSING","BOT_KHONG_NOP":"BOT_NO_SUBMIT","BOT_HET_HAN":"BOT_TIMEOUT","BOT_LOI":"BOT_ERROR","NGAN_SACH":"BUDGET_EXCEEDED","CHUA_CO_MODEL_PHU":"NO_AUX_MODEL","CHUA_NOI_GOOGLE":"GOOGLE_NOT_CONNECTED","BANG_DOI":"TABLE_CHANGED","GIA_TRI_SAI":"INVALID_VALUE","KHONG_THAY_DONG":"ROW_NOT_FOUND","KENH_LOI":"CHANNEL_ERROR","KHONG_CON_NGUOI_DUYET":"NO_APPROVER_LEFT","GIAN_DOAN":"INTERRUPTED","LOI_KHAC":"OTHER_ERROR","CONG_THUC_SAI":"FORMULA_INVALID","KET_NOI_THIEU":"CONNECTOR_MISSING","KET_NOI_TU_CHOI":"CONNECTOR_DENIED","KET_NOI_DOI":"CONNECTOR_CHANGED","KET_NOI_LOI":"CONNECTOR_ERROR","CAN_DUYET":"NEEDS_APPROVAL","TAM_THOI":"TRANSIENT","CON_TAT":"CHILD_DISABLED","CON_LOI":"CHILD_FAILED","QUA_NHIEU_PHAN_TU":"TOO_MANY_ITEMS","KHONG_PHAI_DANH_SACH":"NOT_A_LIST","NHANH_LOI":"BRANCH_FAILED","CHAN_VONG":"LOOP_BLOCKED"}'::jsonb
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION aris_tmp_wf_graph(g jsonb) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE kinds jsonb; t text; sid text; k text; v text;
BEGIN
  IF g IS NULL OR jsonb_typeof(g) <> 'object' OR jsonb_typeof(g->'steps') IS DISTINCT FROM 'array' OR jsonb_typeof(g->'edges') IS DISTINCT FROM 'array' THEN RETURN g; END IF;
  SELECT coalesce(jsonb_object_agg(s->>'id', s->>'kind'), '{}'::jsonb) INTO kinds FROM jsonb_array_elements(g->'steps') s WHERE s ? 'id';
  g := jsonb_set(g, '{edges}', coalesce((
    SELECT jsonb_agg(CASE WHEN jsonb_typeof(e->'port') = 'string' THEN jsonb_set(e, '{port}', to_jsonb(aris_tmp_wf_port(kinds->>(e->>'from'), e->>'port'))) ELSE e END ORDER BY i)
    FROM jsonb_array_elements(g->'edges') WITH ORDINALITY AS x(e, i)), '[]'::jsonb));
  g := jsonb_set(g, '{steps}', coalesce((
    SELECT jsonb_agg(CASE WHEN s->>'kind' = 'wait.approval' AND jsonb_typeof(s->'config'->'choices') = 'array'
      THEN jsonb_set(s, '{config,choices}', (SELECT coalesce(jsonb_agg(CASE WHEN jsonb_typeof(c->'key') = 'string' THEN jsonb_set(c, '{key}', to_jsonb(aris_tmp_wf_port('wait.approval', c->>'key'))) ELSE c END ORDER BY j), '[]'::jsonb)
        FROM jsonb_array_elements(s->'config'->'choices') WITH ORDINALITY AS y(c, j)))
      ELSE s END ORDER BY i)
    FROM jsonb_array_elements(g->'steps') WITH ORDINALITY AS x(s, i)), '[]'::jsonb));
  t := g::text;
  t := regexp_replace(t, '\{\{(run|Lần chạy)\.link_tiep_tuc(?=[.}])', '{{\1.resume_link', 'g');
  t := regexp_replace(t, '\{\{(run|Lần chạy)\.ma(?=[.}])', '{{\1.id', 'g');
  FOR sid IN SELECT s->>'id' FROM jsonb_array_elements(g->'steps') s WHERE s->>'kind' = 'trigger.call' AND s->>'id' ~ '^[A-Za-z0-9_]+$' LOOP
    t := regexp_replace(t, '\{\{' || sid || '\.phan_tu(?=[.}])', '{{' || sid || '.item', 'g');
    t := regexp_replace(t, '\{\{' || sid || '\.thu_tu(?=[.}])', '{{' || sid || '.index', 'g');
  END LOOP;
  FOR k, v IN SELECT key, value FROM jsonb_each_text(aris_tmp_wf_codes()) LOOP
    t := replace(t, '"' || k || '"', '"' || v || '"');
    t := replace(t, '\"' || k || '\"', '\"' || v || '\"');
  END LOOP;
  RETURN t::jsonb;
END $$;
--> statement-breakpoint
UPDATE "workflow" SET "draft" = aris_tmp_wf_graph("draft") WHERE "draft" IS DISTINCT FROM aris_tmp_wf_graph("draft");
--> statement-breakpoint
UPDATE "workflow_version" SET "graph" = aris_tmp_wf_graph("graph") WHERE "graph" IS DISTINCT FROM aris_tmp_wf_graph("graph");
--> statement-breakpoint
UPDATE "workflow_draft_backup" SET "graph" = aris_tmp_wf_graph("graph") WHERE "graph" IS DISTINCT FROM aris_tmp_wf_graph("graph");
--> statement-breakpoint
UPDATE "workflow_run" SET "graph_snapshot" = aris_tmp_wf_graph("graph_snapshot") WHERE "graph_snapshot" IS NOT NULL AND "graph_snapshot" IS DISTINCT FROM aris_tmp_wf_graph("graph_snapshot");
--> statement-breakpoint
UPDATE "workflow_step_run" sr SET "port" = aris_tmp_wf_port(k.kind, sr."port")
FROM (
  SELECT r."id" AS run_id, s->>'id' AS step_id, s->>'kind' AS kind
  FROM "workflow_run" r LEFT JOIN "workflow_version" v ON v."id" = r."version_id"
  CROSS JOIN LATERAL jsonb_array_elements(coalesce(r."graph_snapshot", v."graph")->'steps') s
) k
WHERE sr."port" IS NOT NULL AND k.run_id = sr."run_id" AND k.step_id = sr."step_id" AND aris_tmp_wf_port(k.kind, sr."port") <> sr."port";
--> statement-breakpoint
UPDATE "workflow_step_run" SET "error_code" = aris_tmp_wf_codes() ->> "error_code" WHERE aris_tmp_wf_codes() ? "error_code";
--> statement-breakpoint
UPDATE "workflow_approval" SET
  "choices" = (SELECT coalesce(jsonb_agg(CASE WHEN jsonb_typeof(c->'key') = 'string' THEN jsonb_set(c, '{key}', to_jsonb(aris_tmp_wf_port('wait.approval', c->>'key'))) ELSE c END ORDER BY j), '[]'::jsonb) FROM jsonb_array_elements("choices") WITH ORDINALITY AS y(c, j)),
  "decision" = aris_tmp_wf_port('wait.approval', "decision")
WHERE "choices"::text ~ '"(duyet|tu_choi|lua_chon(_[0-9]+)?)"' OR "decision" ~ '^(duyet|tu_choi|lua_chon(_[0-9]+)?)$';
--> statement-breakpoint
DROP FUNCTION aris_tmp_wf_graph(jsonb);
--> statement-breakpoint
DROP FUNCTION aris_tmp_wf_codes();
--> statement-breakpoint
DROP FUNCTION aris_tmp_wf_port(text, text);
