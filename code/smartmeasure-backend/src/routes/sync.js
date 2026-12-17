const express = require('express');
const pool = require('../db/db');
const authMiddleware = require('../middleware/auth_middleware');
const { withUniqueInviteCode, hideInviteCode } = require('../utils/invite_code');

const router = express.Router();

// Protect all routes
router.use(authMiddleware);

// Removes a project's shapes, walls, doors/windows and furniture so an upload
// can write the new version. Explicit deletes, because databases created
// before 001_base_schema.sql may lack ON DELETE CASCADE on these tables.
async function deleteProjectContents(client, projectId) {
  const oldShapes = await client.query(
    'SELECT id FROM shapes WHERE project_id = $1', [projectId]
  );
  for (const row of oldShapes.rows) {
    await client.query('DELETE FROM shape_points  WHERE shape_id = $1', [row.id]);
    await client.query('DELETE FROM wall_real_mm  WHERE shape_id = $1', [row.id]);
    await client.query('DELETE FROM wall_angles   WHERE shape_id = $1', [row.id]);
    await client.query('DELETE FROM wall_lengths  WHERE shape_id = $1', [row.id]);
  }
  await client.query('DELETE FROM shapes          WHERE project_id = $1', [projectId]);
  await client.query('DELETE FROM room_objects    WHERE project_id = $1', [projectId]);
  await client.query('DELETE FROM furniture_items WHERE project_id = $1', [projectId]);
}

// POST /sync/upload
// Flutter sends the entire project data here to save to cloud
router.post('/upload', async (req, res) => {
  const client = await pool.connect();
  try {
    const { project, shapes, roomObjects, furnitureItems, last_modified_at } = req.body;

    // transaction — either everything saves or nothing saves
    await client.query('BEGIN');

    // 1. Upsert project
    let cloudProjectId;

    // If Flutter already knows the cloud project id, find it regardless of owner
    // (collaborators with edit access also need to update the shared project)
    if (project.cloud_project_id) {
      const byId = await client.query(
        'SELECT id, updated_at FROM projects WHERE id = $1',
        [project.cloud_project_id]
      );
      if (byId.rows.length > 0) {
        cloudProjectId = byId.rows[0].id;
      }
    }

    // Fall back to local_id lookup (owner's own projects only)
    const existing = await client.query(
      cloudProjectId
        ? 'SELECT id, updated_at FROM projects WHERE id = $1'
        : 'SELECT id, updated_at FROM projects WHERE user_id = $1 AND local_id = $2',
      cloudProjectId ? [cloudProjectId] : [req.user.userId, project.local_id]
    );

    if (existing.rows.length > 0) {
      cloudProjectId = existing.rows[0].id;

      // Verify edit permission: owner always allowed; collaborator needs can_edit=true
      const projectMeta = await client.query(
        'SELECT user_id FROM projects WHERE id = $1', [cloudProjectId]
      );
      if (projectMeta.rows[0].user_id !== req.user.userId) {
        const editCheck = await client.query(
          `SELECT can_edit FROM project_collaborators
           WHERE project_id = $1 AND user_id = $2 AND status = 'accepted'`,
          [cloudProjectId, req.user.userId]
        );
        if (editCheck.rows.length === 0 || !editCheck.rows[0].can_edit) {
          await client.query('ROLLBACK');
          client.release();
          return res.status(403).json({ error: 'Edit access not granted' });
        }
      }

      // Conflict detection
      if (last_modified_at) {
        const serverUpdatedAt = existing.rows[0].updated_at;
        if (serverUpdatedAt && new Date(serverUpdatedAt) > new Date(last_modified_at)) {
          await client.query('ROLLBACK');
          client.release();
          return res.status(409).json({
            conflict: true,
            server_updated_at: serverUpdatedAt.toISOString(),
          });
        }
      }

      await client.query(
        'UPDATE projects SET name = $1, updated_at = NOW() WHERE id = $2',
        [project.name, cloudProjectId]
      );
      await deleteProjectContents(client, cloudProjectId);
    } else {
      // Upsert: if another upload of the same local project committed between
      // the lookup above and this insert (e.g. auto-sync + manual sync), reuse
      // its row instead of creating a second cloud copy. Needs the unique
      // index on (user_id, local_id) from migrations 001/007. An invite-code
      // collision is a different unique violation: withUniqueInviteCode retries it.
      const projectResult = await withUniqueInviteCode((inviteCode) => client.query(
        `INSERT INTO projects (user_id, name, local_id, invite_code, updated_at)
         VALUES ($1, $2, $3, $4, NOW())
         ON CONFLICT (user_id, local_id)
         DO UPDATE SET name = EXCLUDED.name, updated_at = NOW()
         RETURNING id, (xmax = 0) AS inserted`,
        [req.user.userId, project.name, project.local_id, inviteCode]
      ), client);
      cloudProjectId = projectResult.rows[0].id;
      if (projectResult.rows[0].inserted === false) {
        // Lost the race: replace the other upload's contents with ours.
        await deleteProjectContents(client, cloudProjectId);
      }
    }

    // 2. Save each shape
    for (const shape of shapes) {
      const shapeResult = await client.query(
        `INSERT INTO shapes (project_id, shape_index, is_closed)
         VALUES ($1, $2, $3) RETURNING id`,
        [cloudProjectId, shape.shape_index, shape.is_closed]
      );
      const cloudShapeId = shapeResult.rows[0].id;

      // Save points
      for (const pt of shape.points) {
        await client.query(
          `INSERT INTO shape_points (shape_id, order_index, x, y)
           VALUES ($1, $2, $3, $4)`,
          [cloudShapeId, pt.order_index, pt.x, pt.y]
        );
      }

      // Save wall real mm
      for (const wm of shape.wall_real_mm) {
        await client.query(
          `INSERT INTO wall_real_mm (shape_id, wall_index, real_mm)
           VALUES ($1, $2, $3)`,
          [cloudShapeId, wm.wall_index, wm.real_mm]
        );
      }

      // Save wall angles
      for (const wa of shape.wall_angles) {
        await client.query(
          `INSERT INTO wall_angles (shape_id, order_index, angle)
           VALUES ($1, $2, $3)`,
          [cloudShapeId, wa.order_index, wa.angle]
        );
      }

      // Save wall lengths
      for (const wl of shape.wall_lengths) {
        await client.query(
          `INSERT INTO wall_lengths (shape_id, order_index, length)
           VALUES ($1, $2, $3)`,
          [cloudShapeId, wl.order_index, wl.length]
        );
      }
    }

    // 3. Save room objects (doors and windows)
    for (const obj of roomObjects) {
      await client.query(
        `INSERT INTO room_objects
         (project_id, object_id, type, wall_index, position_along,
          width_mm, height_mm, elevation_mm, shape_index)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          cloudProjectId,
          obj.object_id,
          obj.type,
          obj.wall_index,
          obj.position_along,
          obj.width_mm,
          obj.height_mm,
          obj.elevation_mm,
          obj.shape_index ?? 0,
        ]
      );
    }

    // 4. Save furniture items
    for (const f of (furnitureItems || [])) {
      await client.query(
        `INSERT INTO furniture_items
         (project_id, shape_index, furniture_id, type,
          position_x, position_y, rotation_deg, width_mm, depth_mm)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          cloudProjectId,
          f.shape_index ?? 0,
          f.furniture_id,
          f.type,
          f.position_x,
          f.position_y,
          f.rotation_deg ?? 0,
          f.width_mm,
          f.depth_mm,
        ]
      );
    }

    await client.query('COMMIT'); // save everything

    const uploaded = await client.query(
      'SELECT updated_at FROM projects WHERE id = $1',
      [cloudProjectId]
    );
    res.json({
      message: 'Project uploaded successfully',
      cloud_project_id: cloudProjectId,
      updated_at: uploaded.rows[0].updated_at.toISOString(),
    });

  } catch (err) {
    await client.query('ROLLBACK'); // undo everything if error
    console.error(err);
    res.status(500).json({ error: 'Upload failed' });
  } finally {
    client.release();
  }
});

// GET /sync/download/:projectId
// Flutter calls this to get a full project from cloud
router.get('/download/:projectId', async (req, res) => {
  try {
    const projectId = req.params.projectId;

    // Verify access: owner or accepted collaborator
    const projectResult = await pool.query(
      `SELECT p.* FROM projects p
       WHERE p.id = $1
         AND (
           p.user_id = $2
           OR EXISTS (
             SELECT 1 FROM project_collaborators pc
             WHERE pc.project_id = p.id
               AND pc.user_id = $2
               AND pc.status = 'accepted'
           )
         )`,
      [projectId, req.user.userId]
    );

    if (projectResult.rows.length === 0) {
      return res.status(404).json({ error: 'Project not found or access denied' });
    }

    // Get all shapes for this project
    const shapesResult = await pool.query(
      'SELECT * FROM shapes WHERE project_id = $1 ORDER BY shape_index ASC',
      [projectId]
    );

    // For each shape get its points, wall data
    const shapesWithData = await Promise.all(
      shapesResult.rows.map(async (shape) => {
        const points = await pool.query(
          'SELECT * FROM shape_points WHERE shape_id = $1 ORDER BY order_index ASC',
          [shape.id]
        );
        const wallMm = await pool.query(
          'SELECT * FROM wall_real_mm WHERE shape_id = $1',
          [shape.id]
        );
        const wallAngles = await pool.query(
          'SELECT * FROM wall_angles WHERE shape_id = $1 ORDER BY order_index ASC',
          [shape.id]
        );
        const wallLengths = await pool.query(
          'SELECT * FROM wall_lengths WHERE shape_id = $1 ORDER BY order_index ASC',
          [shape.id]
        );

        return {
          ...shape,
          points: points.rows,
          wall_real_mm: wallMm.rows,
          wall_angles: wallAngles.rows,
          wall_lengths: wallLengths.rows,
        };
      })
    );

    // Get room objects for this project
    const objectsResult = await pool.query(
      'SELECT * FROM room_objects WHERE project_id = $1',
      [projectId]
    );

    // Get furniture items for this project
    const furnitureResult = await pool.query(
      'SELECT * FROM furniture_items WHERE project_id = $1',
      [projectId]
    );

    res.json({
      project: hideInviteCode(projectResult.rows[0], req.user.userId),
      shapes: shapesWithData,
      roomObjects: objectsResult.rows,
      furnitureItems: furnitureResult.rows,
    });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Download failed' });
  }
});

// GET /sync/updates/:projectId?since=<ISO_timestamp>
router.get('/updates/:projectId', async (req, res) => {
  try {
    const projectId = req.params.projectId;
    const since = req.query.since;

    const accessCheck = await pool.query(
      `SELECT p.* FROM projects p
       WHERE p.id = $1
         AND (
           p.user_id = $2
           OR EXISTS (
             SELECT 1 FROM project_collaborators pc
             WHERE pc.project_id = p.id
               AND pc.user_id = $2
               AND pc.status = 'accepted'
           )
         )`,
      [projectId, req.user.userId]
    );
    if (accessCheck.rows.length === 0) {
      return res.status(404).json({ error: 'Access denied' });
    }

    const project = hideInviteCode(accessCheck.rows[0], req.user.userId);
    if (since && project.updated_at) {
      const serverTime = new Date(project.updated_at).getTime();
      const clientTime = new Date(since).getTime();
      if (serverTime <= clientTime) {
        return res.json({ updated: false });
      }
    }

    const shapesResult = await pool.query(
      'SELECT * FROM shapes WHERE project_id = $1 ORDER BY shape_index ASC',
      [projectId]
    );
    const shapesWithData = await Promise.all(
      shapesResult.rows.map(async (shape) => {
        const [points, wallMm, wallAngles, wallLengths] = await Promise.all([
          pool.query('SELECT * FROM shape_points WHERE shape_id = $1 ORDER BY order_index ASC', [shape.id]),
          pool.query('SELECT * FROM wall_real_mm  WHERE shape_id = $1', [shape.id]),
          pool.query('SELECT * FROM wall_angles   WHERE shape_id = $1 ORDER BY order_index ASC', [shape.id]),
          pool.query('SELECT * FROM wall_lengths  WHERE shape_id = $1 ORDER BY order_index ASC', [shape.id]),
        ]);
        return { ...shape, points: points.rows, wall_real_mm: wallMm.rows,
                 wall_angles: wallAngles.rows, wall_lengths: wallLengths.rows };
      })
    );
    const objectsResult = await pool.query(
      'SELECT * FROM room_objects WHERE project_id = $1', [projectId]
    );
    const furnitureResult = await pool.query(
      'SELECT * FROM furniture_items WHERE project_id = $1', [projectId]
    );

    res.json({
      updated: true,
      project,
      shapes: shapesWithData,
      roomObjects: objectsResult.rows,
      furnitureItems: furnitureResult.rows,
    });

  } catch (err) {
    console.error('Updates error:', err);
    res.status(500).json({ error: 'Failed to check updates' });
  }
});

// POST /sync/heartbeat
// Flutter calls this every 30 s while the sketch screen is open
router.post('/heartbeat', async (req, res) => {
  try {
    const { project_id } = req.body;
    if (!project_id) return res.status(400).json({ error: 'project_id required' });

    // Verify the caller has access (owner or accepted collaborator)
    const access = await pool.query(
      `SELECT 1 FROM projects p
       WHERE p.id = $1
         AND (
           p.user_id = $2
           OR EXISTS (
             SELECT 1 FROM project_collaborators pc
             WHERE pc.project_id = p.id
               AND pc.user_id = $2
               AND pc.status = 'accepted'
           )
         )`,
      [project_id, req.user.userId]
    );
    if (access.rows.length === 0) {
      return res.status(404).json({ error: 'Access denied' });
    }

    // Upsert presence — create or refresh the timestamp
    await pool.query(
      `INSERT INTO project_presence (project_id, user_id, last_seen_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (project_id, user_id)
       DO UPDATE SET last_seen_at = NOW()`,
      [project_id, req.user.userId]
    );

    res.json({ ok: true });
  } catch (err) {
    console.error('Heartbeat error:', err);
    res.status(500).json({ error: 'Heartbeat failed' });
  }
});

// GET /sync/active-collaborators/:projectId
// Returns other users seen on this project in the last 2 minutes
router.get('/active-collaborators/:projectId', async (req, res) => {
  try {
    const projectId = req.params.projectId;

    // Verify access
    const access = await pool.query(
      `SELECT 1 FROM projects p
       WHERE p.id = $1
         AND (
           p.user_id = $2
           OR EXISTS (
             SELECT 1 FROM project_collaborators pc
             WHERE pc.project_id = p.id
               AND pc.user_id = $2
               AND pc.status = 'accepted'
           )
         )`,
      [projectId, req.user.userId]
    );
    if (access.rows.length === 0) {
      return res.status(404).json({ error: 'Access denied' });
    }

    const result = await pool.query(
      `SELECT u.email, pp.last_seen_at
       FROM project_presence pp
       JOIN users u ON u.id = pp.user_id
       WHERE pp.project_id = $1
         AND pp.user_id != $2
         AND pp.last_seen_at > NOW() - INTERVAL '2 minutes'
       ORDER BY pp.last_seen_at DESC`,
      [projectId, req.user.userId]
    );

    res.json(result.rows);
  } catch (err) {
    console.error('Active collaborators error:', err);
    res.status(500).json({ error: 'Failed to get active collaborators' });
  }
});

module.exports = router;