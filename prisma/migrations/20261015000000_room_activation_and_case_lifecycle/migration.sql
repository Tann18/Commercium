-- AlterTable
ALTER TABLE "EventRoom" ADD COLUMN IF NOT EXISTS "isActive" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "CaseDocument" ADD COLUMN IF NOT EXISTS "releasedAtUtc" TIMESTAMPTZ;

-- ============================================================================
-- Triggers: Room Activation & Active Room Coordinator Cardinality
-- ============================================================================

-- 1. Enforce that an operational room can only be activated when it has exactly two coordinators
CREATE OR REPLACE FUNCTION check_room_activation() 
RETURNS TRIGGER AS $$
DECLARE
  v_coord_count INT;
BEGIN
  IF NEW."isActive" = true THEN
    SELECT COUNT(*) INTO v_coord_count 
    FROM "CoordinatorAssignment" 
    WHERE "roomId" = NEW.id;

    IF v_coord_count <> 2 THEN
      RAISE EXCEPTION 'Room % cannot be activated: requires exactly 2 designated coordinators (found %)', NEW.id, v_coord_count;
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_room_activation ON "EventRoom";
CREATE TRIGGER trg_room_activation
BEFORE INSERT OR UPDATE OF "isActive" ON "EventRoom"
FOR EACH ROW EXECUTE FUNCTION check_room_activation();

-- 2. Prevent removing or reassigning coordinators from an active operational room
CREATE OR REPLACE FUNCTION check_active_room_coordinator_removal() 
RETURNS TRIGGER AS $$
DECLARE
  v_is_active BOOLEAN;
BEGIN
  SELECT "isActive" INTO v_is_active 
  FROM "EventRoom" 
  WHERE id = OLD."roomId" 
  FOR UPDATE;

  IF v_is_active = true THEN
    RAISE EXCEPTION 'Cannot remove coordinator assignment from active room %. Deactivate room first.', OLD."roomId";
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_active_room_coordinator_removal ON "CoordinatorAssignment";
CREATE TRIGGER trg_active_room_coordinator_removal
BEFORE DELETE OR UPDATE OF "roomId" ON "CoordinatorAssignment"
FOR EACH ROW EXECUTE FUNCTION check_active_room_coordinator_removal();
