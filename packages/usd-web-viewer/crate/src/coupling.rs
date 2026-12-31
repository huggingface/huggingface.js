//! SimReady joint couplings: one joint driving another through an OmniGraph.

use openusd::{sdf, usd};
use serde::Serialize;

use crate::extract::token_attr;
use crate::physics::{float, position_unit};

/// A one-way SimReady drive target in meters or degrees, independent of mimic joints.
#[derive(Serialize)]
pub struct Coupling {
    pub reference: String,
    pub scale: f32,
    pub offset: f32,
    pub lower: f32,
    pub upper: f32,
}

/// The joint `write` drives and its link. Recognizes only the fixed read → multiply → add → clamp → write pattern:
/// follows the authored connections, never executes a graph or infers links from joint names.
pub fn coupling(write: &usd::Prim, meters_per_unit: f64) -> Option<(sdf::Path, Coupling)> {
    let stage = write.stage();
    let graph = write.path().parent()?;
    let node = |prim: &usd::Prim, input: &str, output: &str, kind: &str| {
        let connections = prim.attribute(input).connections().ok()?;
        let [source] = connections.as_slice() else {
            return None;
        };
        if source.as_str().rsplit_once('.')?.1 != output || source.prim_path().parent()? != graph {
            return None;
        }
        let upstream = stage.prim(source.prim_path()).ok()?;
        (token_attr(&upstream, "node:type")? == kind).then_some(upstream)
    };
    let target = |prim: &usd::Prim, name: &str| {
        if token_attr(prim, "inputs:name")? != name {
            return None;
        }
        let targets = prim.relationship("inputs:prim").targets().ok()?;
        let [path] = targets.as_slice() else {
            return None;
        };
        Some(path.clone())
    };
    // The hinge or slider whose `attribute` a node names, and its unit in public units.
    let joint = |prim: &usd::Prim, attribute: fn(&str) -> String| {
        [
            ("angular", "PhysicsRevoluteJoint"),
            ("linear", "PhysicsPrismaticJoint"),
        ]
        .into_iter()
        .find_map(|(axis, ty)| {
            let path = target(prim, &attribute(axis))?;
            let authored = stage.prim(&path).ok()?.type_name().ok()??;
            (authored.as_str() == ty).then(|| (path, position_unit(ty, meters_per_unit)))
        })
    };
    let constant = |prim: &usd::Prim, input: &str| {
        let source = node(
            prim,
            input,
            "inputs:value",
            "omni.graph.nodes.ConstantFloat",
        )?;
        float(&source, "inputs:value")
    };
    let (driven, driven_unit) =
        joint(write, |axis| format!("drive:{axis}:physics:targetPosition"))?;
    let gate = node(
        write,
        "inputs:execIn",
        "outputs:execTrue",
        "omni.graph.action.Branch",
    )?;
    node(
        &gate,
        "inputs:execIn",
        "outputs:tick",
        "omni.graph.action.OnPlaybackTick",
    )?;
    let enabled = node(
        &gate,
        "inputs:condition",
        "outputs:value",
        "omni.graph.nodes.ReadPrimAttribute",
    )?;
    let flag = "simready:couplingEnabled";
    if !stage
        .prim(target(&enabled, flag)?)
        .ok()?
        .attribute(flag)
        .get::<bool>()
        .ok()??
    {
        return None;
    }

    let clamp = node(
        write,
        "inputs:value",
        "outputs:result",
        "omni.graph.nodes.Clamp",
    )?;
    let add = node(
        &clamp,
        "inputs:input",
        "outputs:sum",
        "omni.graph.nodes.Add",
    )?;
    let multiply = node(
        &add,
        "inputs:a",
        "outputs:product",
        "omni.graph.nodes.Multiply",
    )?;
    let read = node(
        &multiply,
        "inputs:a",
        "outputs:value",
        "omni.graph.nodes.ReadPrimAttribute",
    )?;
    let (reference, reference_unit) =
        joint(&read, |axis| format!("state:{axis}:physics:position"))?;
    let lower = constant(&clamp, "inputs:lower")?;
    let upper = constant(&clamp, "inputs:upper")?;
    if reference == driven || lower > upper {
        return None;
    }
    let scaled = |v: f32, by: f64| (v as f64 * by) as f32;
    Some((
        driven,
        Coupling {
            reference: reference.as_str().to_owned(),
            scale: scaled(
                constant(&multiply, "inputs:b")?,
                driven_unit / reference_unit,
            ),
            offset: scaled(constant(&add, "inputs:b")?, driven_unit),
            lower: scaled(lower, driven_unit),
            upper: scaled(upper, driven_unit),
        },
    ))
}
